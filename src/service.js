/** Shared by the HTTP API, pages and MCP. */
import { draftOne } from './pipeline.js';
import { getSolicitation, setSolicitation } from './store.js';

/** What anyone may see. Fit scores and drafts are the bidder's own business. */
export function publicSolicitation(s, isOperator = false) {
  if (!s) return null;
  const { fit, fit_score, prefilter, error, ...rest } = s;
  return isOperator ? { ...rest, prefilter, fit_score, fit, error } : rest;
}

const drafting = new Set();

/** Draft in the background (a model can take minutes); the cards appear when it finishes. */
export function startDraft(id) {
  const s = getSolicitation(id);
  if (!s) throw new Error('not found');
  if (drafting.has(id)) return { id, status: 'already drafting' };
  drafting.add(id);
  setSolicitation(id, { status: s.status === 'skipped' ? 'read' : s.status });
  draftOne(getSolicitation(id))
    .catch((e) => console.error('draft failed', id, String(e?.message || e).slice(0, 200)))
    .finally(() => drafting.delete(id));
  return { id, status: 'drafting', note: 'The proposal and its queue cards appear when the draft finishes (usually 1-3 minutes).' };
}

export const isDrafting = (id) => drafting.has(id);
