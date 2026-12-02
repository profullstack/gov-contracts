/**
 * Markdown-ish text -> a plain, readable PDF (US Letter, Helvetica), no
 * dependencies. Portals want a PDF upload; this is the proposal as submitted.
 * Headings (#), bullets and paragraphs; everything else is text.
 */

const W = 612;
const H = 792;
const M = 64;

/** Helvetica widths are close enough at ~0.5 em average; wrap by characters. */
function wrap(text, size) {
  const max = Math.floor((W - 2 * M) / (size * 0.5));
  const out = [];
  for (const para of String(text).split('\n')) {
    if (!para.trim()) { out.push(''); continue; }
    let line = '';
    for (const word of para.split(/\s+/)) {
      if ((line ? line.length + 1 : 0) + word.length > max) {
        if (line) out.push(line);
        line = word.length > max ? word.slice(0, max) : word;
      } else line = line ? `${line} ${word}` : word;
    }
    if (line) out.push(line);
  }
  return out;
}

const ascii = (s) => String(s)
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/•/g, '*')
  .replace(/[^\x20-\x7e]/g, '');
const esc = (s) => ascii(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

/** Lay the text out as [{font, size, text}] lines with blank-line gaps. */
function layout(markdown) {
  const lines = [];
  for (const raw of String(markdown).replace(/\r/g, '').split('\n')) {
    const l = raw.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1');
    const h = /^(#{1,4})\s+(.*)$/.exec(l);
    if (h) {
      const size = [0, 18, 15, 13, 12][h[1].length];
      lines.push({ gap: true });
      for (const t of wrap(h[2], size)) lines.push({ font: 'F2', size, text: t });
      continue;
    }
    if (/^\s*\|/.test(l)) { // table row: cells joined
      const cells = l.split('|').map((c) => c.trim()).filter(Boolean);
      if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
      for (const t of wrap(cells.join('  |  '), 10)) lines.push({ font: 'F1', size: 10, text: t });
      continue;
    }
    const b = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(l);
    const text = b ? `${b[2] === '-' || b[2] === '*' ? '*' : b[2]} ${b[3]}` : l.replace(/^>\s?/, '');
    if (!text.trim()) { lines.push({ gap: true }); continue; }
    for (const t of wrap(text, 11)) lines.push({ font: 'F1', size: 11, text: t });
  }
  return lines;
}

/** Returns a Buffer holding a valid PDF. */
export function markdownToPdf(markdown, { title = 'Proposal' } = {}) {
  const pages = [[]];
  let y = H - M;
  for (const l of layout(markdown)) {
    const lh = l.gap ? 8 : l.size * 1.35;
    if (y - lh < M) { pages.push([]); y = H - M; }
    if (!l.gap) pages[pages.length - 1].push(`BT /${l.font} ${l.size} Tf ${M} ${y.toFixed(1)} Td (${esc(l.text)}) Tj ET`);
    y -= lh;
  }
  const objs = [];
  const add = (s) => { objs.push(s); return objs.length; };
  const catalog = add(null);
  const pagesId = add(null);
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const kids = [];
  pages.forEach((ops, i) => {
    const content = `${ops.join('\n')}\nBT /F1 9 Tf ${W / 2 - 20} 36 Td (Page ${i + 1} of ${pages.length}) Tj ET`;
    const c = add(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${c} 0 R >>`));
  });
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  const info = add(`<< /Title (${esc(title)}) /Producer (gov-contracts) >>`);
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
