/**
 * Emailed bids. Some buyers take proposals ONLY by email (Redwood City's
 * permit/CRM RFP: "submitted to the following email address ... mark the
 * Subject ..."). After an operator's Submit click, and only for an address the
 * agent actually read on the buyer's page or RFP, this sends the proposal PDF
 * from the company mailbox (GOV_SMTP_*, Forward Email) with a copy to the
 * sender for the record.
 *
 * This is the only mail transport in the package; submit.js is its only caller.
 */
export function mailerConfigured(env = process.env) {
  return !!(env.GOV_SMTP_HOST && env.GOV_SMTP_USER && env.GOV_SMTP_PASS);
}

const EMAIL_RX = /^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/i;

/** Plain checks before anything goes out: one real-looking address, a subject, a PDF. */
export function validateBidEmail({ to, subject, attachments }) {
  if (!EMAIL_RX.test(String(to || ''))) throw new Error(`not an email address: ${to}`);
  if (!subject || String(subject).length > 300) throw new Error('the email needs a subject (max 300 chars)');
  if (!attachments?.length) throw new Error('the proposal PDF must be attached');
}

/**
 * Send one bid email. `transport` is for tests; by default nodemailer over
 * implicit TLS (465). Returns { messageId, accepted, rejected }.
 */
export async function sendBidEmail({ to, cc, subject, text, attachments }, { env = process.env, transport } = {}) {
  validateBidEmail({ to, subject, attachments });
  let t = transport;
  if (!t) {
    if (!mailerConfigured(env)) throw new Error('GOV_SMTP_HOST/USER/PASS are not set, so emailed bids cannot be sent');
    const nodemailer = (await import('nodemailer')).default;
    const port = Number(env.GOV_SMTP_PORT || 465);
    t = nodemailer.createTransport({ host: env.GOV_SMTP_HOST, port, secure: port === 465, auth: { user: env.GOV_SMTP_USER, pass: env.GOV_SMTP_PASS } });
  }
  const from = env.GOV_SMTP_FROM || env.GOV_SMTP_USER;
  const info = await t.sendMail({
    from,
    to,
    ...(cc ? { cc } : {}),
    bcc: env.GOV_SMTP_USER, // our own copy of what was sent
    subject,
    text,
    attachments: attachments.map((a) => ({ filename: a.name, content: Buffer.from(a.base64, 'base64'), contentType: a.mime })),
  });
  return { messageId: info.messageId, accepted: info.accepted || [], rejected: info.rejected || [] };
}
