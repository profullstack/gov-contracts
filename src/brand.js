/**
 * The bidder's brand for documents that go out (proposal PDFs, cover letters).
 * Defaults come from Profullstack's media kit (https://profullstack.com/media.md):
 * legal name, one-line description, boilerplate, press contact, colors and the
 * mark for light backgrounds. GOV_COMPANY (the submission profile) overrides
 * the contact details; GOV_BRAND (JSON) overrides anything else, including
 * `logo` (a PNG path).
 */
import { fileURLToPath } from 'node:url';
import { currentOrg } from './niche.js';

export const MEDIA_KIT = {
  name: 'Profullstack, Inc.',
  short_name: 'Profullstack',
  tagline: 'Agentic engineering firm',
  location: 'Los Gatos, California',
  website: 'profullstack.com',
  contact_name: 'Anthony Ettinger',
  contact_title: 'Founder & CEO',
  email: 'anthony@profullstack.com',
  phone: '+1-408-656-2473',
  boilerplate:
    'Profullstack, Inc. is an agentic engineering firm based in Los Gatos, California. Senior engineers direct fleets of AI coding agents on client codebases, and every change ships through review, tests and CI. Founder Anthony Ettinger brings 30 years of engineering at Yahoo!, IBM and PayPal. Profullstack also builds and runs its own portfolio of products, including the CoinPay payment platform, the ThreatCrush intrusion detection daemon and the PairUX screen sharing app, on one shared open source stack.',
  colors: { red: '#E02337', magenta: '#BA18AA', ink: '#1B1B1B', muted: '#5F6368', rule: '#D9D9D9' },
  logo: fileURLToPath(new URL('../assets/profullstack-mark.png', import.meta.url)),
};

const parse = (s) => {
  try { const v = JSON.parse(s || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
};

/** Brand for documents: media kit, then GOV_COMPANY contact details, then GOV_BRAND. */
export function brand(env = process.env) {
  const org = currentOrg();
  const envC = parse(env.GOV_COMPANY);
  // Another organization gets its own letterhead: its name and details, no Profullstack mark or boilerplate.
  if (!org.isDefault) {
    const oc = org.company || {};
    const name = oc.legal_name || org.name;
    const niches = org.profile.niches.filter((n) => n.enabled !== false).map((n) => n.name);
    return {
      name,
      short_name: oc.dba || name.replace(/,?\s+(inc|llc|l\.l\.c|corp|corporation|co|ltd)\.?$/i, ''),
      tagline: oc.tagline || niches.slice(0, 2).join(' and ') || '',
      location: oc.city && oc.state ? `${oc.city}, ${oc.state}` : '',
      website: String(oc.website || org.domain || '').replace(/^https?:\/\//, '').replace(/\/$/, ''),
      contact_name: oc.contact_name || '', contact_title: oc.contact_title || '', email: oc.contact_email || '', phone: oc.phone || '',
      boilerplate: oc.boilerplate || org.profile.summary,
      colors: MEDIA_KIT.colors,
      logo: null,
    };
  }
  const c = { ...envC, ...(org.company || {}) };
  const b = parse(env.GOV_BRAND);
  const fromCompany = {
    ...(c.legal_name ? { name: c.legal_name } : {}),
    ...(c.website ? { website: String(c.website).replace(/^https?:\/\//, '').replace(/\/$/, '') } : {}),
    ...(c.contact_name ? { contact_name: c.contact_name } : {}),
    ...(c.contact_title ? { contact_title: c.contact_title } : {}),
    ...(c.contact_email ? { email: c.contact_email } : {}),
    ...(c.tagline ? { tagline: c.tagline } : {}),
    ...(c.boilerplate ? { boilerplate: c.boilerplate } : {}),
    ...(c.phone ? { phone: c.phone } : {}),
    ...(c.city && c.state ? { location: `${c.city}, ${c.state}` } : {}),
  };
  return { ...MEDIA_KIT, ...fromCompany, ...b, colors: { ...MEDIA_KIT.colors, ...(b.colors || {}) } };
}
