/**
 * Markdown-ish text -> a branded PDF (US Letter), no dependencies. Portals want
 * a PDF upload; this is the proposal as submitted.
 *
 * Page 1 opens with a letterhead: the company mark, name, description,
 * location and contact, over a red-to-magenta rule (brand.js, from the media
 * kit). Later pages carry a small running header. Every page has a footer with
 * the company, website and page number. Headings (#), bullets, tables and
 * paragraphs; everything else is text. Helvetica with real widths, so wrapping
 * and right-aligned text are exact.
 */
import { readFileSync } from 'node:fs';
import { deflateSync, inflateSync } from 'node:zlib';
import { brand as defaultBrand } from './brand.js';

const W = 612;
const H = 792;
const M = 60;
const TOP_FIRST = 128; // space the letterhead takes on page 1
const TOP_NEXT = 70; // running header on later pages
const BOTTOM = 62; // footer

/* Helvetica and Helvetica-Bold advance widths (1/1000 em), chars 32..126 (Adobe AFM). */
const HV = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const HB = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];

const ascii = (s) => String(s)
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/[•·]/g, '*')
  .replace(/×/g, 'x').replace(/…/g, '...')
  .replace(/[^\x20-\x7e]/g, '');
const esc = (s) => ascii(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

export function textWidth(s, size, bold = false) {
  const t = bold ? HB : HV;
  let w = 0;
  for (const ch of ascii(s)) w += t[ch.charCodeAt(0) - 32] ?? 556;
  return (w * size) / 1000;
}

function wrap(text, size, bold, max = W - 2 * M) {
  const out = [];
  for (const para of String(text).split('\n')) {
    if (!para.trim()) { out.push(''); continue; }
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (textWidth(next, size, bold) <= max) { line = next; continue; }
      if (line) out.push(line);
      let w = word;
      while (textWidth(w, size, bold) > max) { // a URL or a very long token
        let n = w.length - 1;
        while (n > 1 && textWidth(w.slice(0, n), size, bold) > max) n--;
        out.push(w.slice(0, n));
        w = w.slice(n);
      }
      line = w;
    }
    if (line) out.push(line);
  }
  return out;
}

const rgb = (hex) => {
  const h = String(hex).replace('#', '');
  return [0, 2, 4].map((i) => (parseInt(h.slice(i, i + 2), 16) || 0) / 255);
};
const fill = (hex) => `${rgb(hex).map((v) => v.toFixed(3)).join(' ')} rg`;
const stroke = (hex) => `${rgb(hex).map((v) => v.toFixed(3)).join(' ')} RG`;

/* ------------------------------------------------------------------- image -- */

/** An 8-bit RGBA/RGB PNG -> { w, h, rgb, alpha } (deflated), for an image XObject with an SMask. */
export function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let p = 8;
  let w = 0, h = 0, depth = 0, type = 0, interlace = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const kind = buf.toString('latin1', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (kind === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; type = data[9]; interlace = data[12]; }
    else if (kind === 'IDAT') idat.push(data);
    else if (kind === 'IEND') break;
    p += 12 + len;
  }
  if (depth !== 8 || interlace || ![2, 6].includes(type)) throw new Error('only 8-bit non-interlaced RGB/RGBA PNGs');
  const bpp = type === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp] : 0;
      const b = y > 0 ? px[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? px[(y - 1) * stride + x - bpp] : 0;
      let v = raw[src + x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const q = a + b - c; const pa = Math.abs(q - a); const pb = Math.abs(q - b); const pc = Math.abs(q - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[y * stride + x] = v & 255;
    }
  }
  const color = Buffer.alloc(w * h * 3);
  const alpha = type === 6 ? Buffer.alloc(w * h) : null;
  for (let i = 0; i < w * h; i++) {
    color[i * 3] = px[i * bpp]; color[i * 3 + 1] = px[i * bpp + 1]; color[i * 3 + 2] = px[i * bpp + 2];
    if (alpha) alpha[i] = px[i * 4 + 3];
  }
  return { w, h, rgb: deflateSync(color), alpha: alpha ? deflateSync(alpha) : null };
}

const logoCache = new Map();
function loadLogo(path) {
  if (!path) return null;
  if (!logoCache.has(path)) {
    try { logoCache.set(path, decodePng(readFileSync(path))); } catch (e) { console.error('pdf logo', path, String(e?.message || e)); logoCache.set(path, null); }
  }
  return logoCache.get(path);
}

/* ------------------------------------------------------------------ layout -- */

/** Lay the text out as [{font, size, text, color, indent}] lines with blank-line gaps. */
function layout(markdown, b) {
  const lines = [];
  let first = true;
  let table = null;
  for (const raw of String(markdown).replace(/\r/g, '').split('\n')) {
    const l = raw.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1 ($2)');
    const h = /^(#{1,4})\s+(.*)$/.exec(l);
    if (h) {
      const level = h[1].length;
      const size = [0, 20, 14, 12, 11][level];
      const color = level === 1 ? b.colors.ink : level === 2 ? b.colors.red : b.colors.ink;
      if (!first) lines.push({ gap: level <= 2 ? 14 : 8 });
      wrap(h[2], size, true).forEach((t, i) => lines.push({ font: 'F2', size, text: t, color, keep: i === 0 }));
      if (level === 1) lines.push({ rule: true });
      lines.push({ gap: 4 });
      first = false;
      continue;
    }
    first = false;
    if (/^\s*\|/.test(l)) { // table: collect rows, laid out when the table ends
      const cells = l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      if (cells.every((c) => /^:?-+:?$/.test(c))) { if (table) table.header = true; continue; }
      if (!table) { table = { rows: [] }; lines.push({ table }); }
      table.rows.push(cells);
      continue;
    }
    table = null;
    const bl = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(l);
    if (bl) {
      const marker = bl[2] === '-' || bl[2] === '*' ? '-' : bl[2];
      const indent = 14 + Math.min(bl[1].length, 6) * 4;
      wrap(bl[3], 10.5, false, W - 2 * M - indent).forEach((t, i) => lines.push({ font: 'F1', size: 10.5, text: t, color: b.colors.ink, indent, marker: i === 0 ? marker : null }));
      continue;
    }
    const text = l.replace(/^>\s?/, '');
    if (!text.trim()) { lines.push({ gap: 7 }); continue; }
    for (const t of wrap(text, 10.5, false)) lines.push({ font: 'F1', size: 10.5, text: t, color: b.colors.ink });
  }
  const flat = lines.flatMap((l) => (l.table ? tableLines(l.table, b) : [l]));
  // A heading keeps its section with it when the section is short (up to ~12 lines), else three lines.
  flat.forEach((l, i) => {
    if (!l.keep) return;
    let need = 0;
    let j = i + 1;
    for (; j < flat.length && !flat[j].keep && need < 200; j++) need += lineHeight(flat[j]);
    l.need = j >= flat.length || flat[j].keep ? Math.min(need, 200) : 48;
    if (need >= 200) l.need = 48;
  });
  return flat;
}

function lineHeight(l) {
  return l.gap ? l.gap : l.rule ? 10 : l.row ? l.row.h * l.row.size * 1.35 + 6 : l.size * 1.42;
}

/**
 * A markdown table -> rows of wrapped cells. Column widths follow the content
 * (longest cell, capped), the header row is bold over a rule, rows are ruled.
 */
function tableLines({ rows: all, header }, b) {
  // Columns empty in every body row (an unused "Section") are dropped.
  const body = header ? all.slice(1) : all;
  const n0 = Math.max(...all.map((r) => r.length));
  const keepCol = Array.from({ length: n0 }, (_, i) => body.some((r) => (r[i] || '').trim()));
  const rows = all.map((r) => r.filter((_, i) => keepCol[i]));
  const n = keepCol.filter(Boolean).length || 1;
  const width = W - 2 * M;
  const size = 9.5;
  const pad = 6;
  const w = (t, bold) => textWidth(t, size, bold);
  // Every column fits its longest word (bold in the header); the rest is shared by how much text each has.
  const min = Array.from({ length: n }, (_, i) => Math.max(...rows.map((r, ri) => Math.max(0, ...String(r[i] || '').split(/\s+/).map((x) => w(x, header && ri === 0))))) + 2 * pad);
  const want = Array.from({ length: n }, (_, i) => Math.max(min[i], Math.min(Math.max(...rows.map((r, ri) => w(r[i] || '', header && ri === 0))) + 2 * pad, width * 0.62)));
  const fixed = min.reduce((a, x) => a + x, 0);
  const total = want.reduce((a, x) => a + x, 0);
  let cols;
  if (total <= width) { cols = [...want]; cols[0] += width - total; }
  else if (fixed >= width) cols = min.map((x) => (x / fixed) * width);
  else { const room = width - fixed; const extra = want.map((x, i) => x - min[i]); const sum = extra.reduce((a, x) => a + x, 0) || 1; cols = min.map((x, i) => x + (extra[i] / sum) * room); }
  const out = [{ gap: 4 }];
  rows.forEach((r, ri) => {
    const bold = header && ri === 0;
    const wrapped = cols.map((cw, i) => wrap(r[i] || '', size, bold, cw - 2 * pad));
    const h = Math.max(1, ...wrapped.map((w) => w.length));
    out.push({ row: { cols, wrapped, h, size, bold, rule: bold ? b.colors.ink : b.colors.rule } });
  });
  out.push({ gap: 6 });
  return out;
}

/** A horizontal red-to-magenta rule (the gradient in the mark). */
function gradientRule(x, y, width, height, b) {
  const [r1, g1, b1] = rgb(b.colors.red);
  const [r2, g2, b2] = rgb(b.colors.magenta);
  const n = 48;
  const ops = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    ops.push(`${(r1 + (r2 - r1) * t).toFixed(3)} ${(g1 + (g2 - g1) * t).toFixed(3)} ${(b1 + (b2 - b1) * t).toFixed(3)} rg ${(x + (width * i) / n).toFixed(2)} ${y.toFixed(2)} ${(width / n + 0.3).toFixed(2)} ${height} re f`);
  }
  return ops.join('\n');
}

const text = (font, size, x, y, s, color) => `${fill(color)} BT /${font} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td (${esc(s)}) Tj ET`;
const right = (font, size, xr, y, s, color) => text(font, size, xr - textWidth(s, size, font === 'F2'), y, s, color);

function fit(s, size, bold, max) {
  let t = ascii(s);
  if (textWidth(t, size, bold) <= max) return t;
  while (t.length > 1 && textWidth(`${t}...`, size, bold) > max) t = t.slice(0, -1);
  return `${t.trimEnd()}...`;
}

function letterhead(b, logo) {
  const ops = [];
  const top = H - 46;
  let x = M;
  if (logo) {
    const lh = 40;
    const lw = (logo.w / logo.h) * lh;
    ops.push(`q ${lw.toFixed(2)} 0 0 ${lh} ${M} ${top - lh + 6} cm /Logo Do Q`);
    x = M + lw + 14;
  }
  ops.push(text('F2', 17, x, top - 14, b.short_name || b.name, b.colors.ink));
  ops.push(text('F1', 9.5, x, top - 28, b.tagline, b.colors.muted));
  const xr = W - M;
  const contact = [b.name, b.location, [b.website, b.email].filter(Boolean).join('  |  '), b.phone].filter(Boolean);
  contact.forEach((s, i) => ops.push(right(i === 0 ? 'F2' : 'F1', i === 0 ? 9.5 : 8.5, xr, top - 2 - i * 11.5, s, i === 0 ? b.colors.ink : b.colors.muted)));
  ops.push(gradientRule(M, H - 104, W - 2 * M, 2.5, b));
  return ops.join('\n');
}

function runningHeader(b, logo, title) {
  const ops = [];
  const y = H - 44;
  let x = M;
  if (logo) {
    const lh = 16;
    const lw = (logo.w / logo.h) * lh;
    ops.push(`q ${lw.toFixed(2)} 0 0 ${lh} ${M} ${y - 4} cm /Logo Do Q`);
    x = M + lw + 8;
  }
  ops.push(text('F2', 9, x, y, b.name, b.colors.ink));
  const xr = W - M;
  ops.push(right('F1', 8.5, xr, y, fit(title, 8.5, false, W - 2 * M - 200), b.colors.muted));
  ops.push(gradientRule(M, y - 12, W - 2 * M, 1, b));
  return ops.join('\n');
}

function footer(b, i, n) {
  const y = 34;
  return [
    `${stroke(b.colors.rule)} 0.5 w ${M} ${y + 14} m ${W - M} ${y + 14} l S`,
    text('F1', 8, M, y, [b.name, b.website].filter(Boolean).join('  |  '), b.colors.muted),
    right('F1', 8, W - M, y, `Page ${i + 1} of ${n}`, b.colors.muted),
  ].join('\n');
}

/** Returns a Buffer holding a valid PDF. `brand` defaults to brand.js (media kit + env). */
export function markdownToPdf(markdown, { title = 'Proposal', brand = defaultBrand() } = {}) {
  const b = brand;
  const logo = loadLogo(b.logo);
  const pages = [[]];
  let y = H - TOP_FIRST;
  for (const l of layout(markdown, b)) {
    const lh = lineHeight(l);
    // A heading keeps at least three body lines with it.
    if (y - lh < BOTTOM || (l.keep && y - lh - (l.need ?? 48) < BOTTOM)) {
      pages.push([]);
      y = H - TOP_NEXT - 8;
      if (l.gap || l.rule) continue;
    }
    const ops = pages[pages.length - 1];
    if (l.rule) ops.push(gradientRule(M, y - 2, 72, 2, b));
    else if (l.row) {
      const { cols, wrapped, size: s, bold, rule } = l.row;
      let x = M;
      wrapped.forEach((cell, i) => {
        cell.forEach((t, j) => ops.push(text(bold ? 'F2' : 'F1', s, x + 6, y - j * s * 1.35, t, b.colors.ink)));
        x += cols[i];
      });
      const yb = y - lh + s * 0.9;
      ops.push(`${stroke(rule)} ${bold ? 0.8 : 0.4} w ${M} ${yb.toFixed(2)} m ${W - M} ${yb.toFixed(2)} l S`);
    }
    else if (!l.gap) {
      const x = M + (l.indent || 0);
      if (l.marker) {
        if (l.marker === '-') ops.push(`${fill(b.colors.red)} ${(x - 9).toFixed(2)} ${(y + l.size * 0.3).toFixed(2)} 3 3 re f`);
        else ops.push(right('F2', l.size, x - 4, y, l.marker, b.colors.red));
      }
      ops.push(text(l.font, l.size, x, y, l.text, l.color));
    }
    y -= lh;
  }

  const objs = [];
  const add = (s) => { objs.push(s); return objs.length; };
  const catalog = add(null);
  const pagesId = add(null);
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  let xobj = '';
  if (logo) {
    const smask = logo.alpha ? add({ dict: `<< /Type /XObject /Subtype /Image /Width ${logo.w} /Height ${logo.h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${logo.alpha.length} >>`, data: logo.alpha }) : null;
    const img = add({ dict: `<< /Type /XObject /Subtype /Image /Width ${logo.w} /Height ${logo.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode${smask ? ` /SMask ${smask} 0 R` : ''} /Length ${logo.rgb.length} >>`, data: logo.rgb });
    xobj = ` /XObject << /Logo ${img} 0 R >>`;
  }
  const kids = [];
  pages.forEach((ops, i) => {
    const head = i === 0 ? letterhead(b, logo) : runningHeader(b, logo, title);
    const content = `${head}\n${ops.join('\n')}\n${footer(b, i, pages.length)}`;
    const c = add(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >>${xobj} >> /Contents ${c} 0 R >>`));
  });
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  const info = add(`<< /Title (${esc(title)}) /Author (${esc(b.name)}) /Creator (${esc(b.name)}) /Producer (gov-contracts) >>`);

  const parts = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let size = parts[0].length;
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(size);
    const chunk = typeof o === 'string'
      ? Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, 'latin1')
      : Buffer.concat([Buffer.from(`${i + 1} 0 obj\n${o.dict}\nstream\n`, 'latin1'), o.data, Buffer.from('\nendstream\nendobj\n', 'latin1')]);
    parts.push(chunk);
    size += chunk.length;
  });
  const xref = size;
  parts.push(Buffer.from(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`, 'latin1'));
  return Buffer.concat(parts);
}
