// Receipts: reading the vendor, date and total (by hand, or with your AI key), and matching
// each receipt to the bank transaction it belongs to.
import { AiError } from './categorise.js';
import { payeeKey } from './categorise.js';

export const RECEIPT_TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.pdf': 'application/pdf' };
export const MAX_RECEIPT = 10 * 1048576;

const days = (a, b) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 864e5);
const words = (s) => new Set(String(s ?? '').toLowerCase().replace(/[^a-z& ]+/g, ' ').split(/\s+/).filter((w) => w.length > 2));

/**
 * How well a receipt fits a transaction, from 0 to 1. The amount has to match to the cent
 * (or within 1% for card tips and currency rounding); the date has to be close; the vendor helps.
 */
export function matchScore(receipt, txn) {
  if (!receipt.total || txn.amount >= 0) return 0;
  const paid = -txn.amount;
  const diff = Math.abs(paid - receipt.total);
  if (diff > Math.max(1, Math.round(receipt.total * 0.01)) && diff > Math.round(receipt.total * 0.25)) return 0;
  let score = diff === 0 ? 0.6 : diff <= Math.round(receipt.total * 0.01) ? 0.45 : 0.15; // up to 25% for tips
  if (receipt.date) {
    const d = days(txn.date, receipt.date); // banks post a day or more after the purchase
    if (d < -2 || d > 10) return 0;
    score += d >= 0 && d <= 5 ? 0.25 : 0.1;
  }
  const rv = words(receipt.vendor);
  const tv = words(txn.desc);
  if (rv.size && [...rv].some((w) => tv.has(w))) score += 0.15;
  else if (receipt.vendor && payeeKey(txn.desc).split(' ')[0] && String(receipt.vendor).toLowerCase().includes(payeeKey(txn.desc).split(' ')[0])) score += 0.1;
  return Math.round(Math.min(1, score) * 100) / 100;
}

/** The best transactions for a receipt, best first, leaving out ones that already have a receipt. */
export function candidates(receipt, txns, { limit = 5 } = {}) {
  return txns.filter((t) => !t.receiptId || t.receiptId === receipt.id)
    .map((t) => ({ txn: t, score: matchScore(receipt, t) }))
    .filter((c) => c.score >= 0.4)
    .sort((a, b) => b.score - a.score || Math.abs(days(a.txn.date, receipt.date ?? a.txn.date)) - Math.abs(days(b.txn.date, receipt.date ?? b.txn.date)))
    .slice(0, limit);
}

/** The transaction to match automatically: one clear winner with the exact amount and a close date. */
export function autoMatch(receipt, txns) {
  const c = candidates(receipt, txns);
  if (!c.length || c[0].score < 0.85) return null;
  if (c[1] && c[1].score >= c[0].score - 0.1) return null; // two look alike: ask
  return c[0].txn;
}

const receiptSchema = {
  type: 'object', additionalProperties: false, required: ['vendor', 'date', 'total', 'currency'],
  properties: { vendor: { type: 'string' }, date: { type: 'string' }, total: { type: 'number' }, currency: { type: 'string' } },
};
const ASK = 'This is a receipt or bill. Give the vendor (the business that was paid), the date of purchase as YYYY-MM-DD (empty if not shown), the total paid including tax and tip as a number, and the currency code (such as USD). If it is not a receipt, give an empty vendor and a total of 0.';

/** Reads a receipt image or PDF with the AI model. Returns { vendor, date, total (cents), currency }. */
export async function readReceipt({ provider, key, model, fetch: doFetch = fetch, apiBase }, { data, type, name }) {
  if (!key) throw new AiError('Add an AI key in Settings to read receipts for you, or type the total yourself.');
  const b64 = Buffer.from(data).toString('base64');
  let out;
  try {
    if (provider === 'openai') {
      const part = type === 'application/pdf' ? { type: 'file', file: { filename: name || 'receipt.pdf', file_data: `data:application/pdf;base64,${b64}` } } : { type: 'image_url', image_url: { url: `data:${type};base64,${b64}` } };
      const res = await doFetch(`${apiBase ?? 'https://api.openai.com'}/v1/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: model || 'gpt-4o-mini', messages: [{ role: 'user', content: [{ type: 'text', text: ASK }, part] }], response_format: { type: 'json_schema', json_schema: { name: 'receipt', strict: true, schema: receiptSchema } } }) });
      const d = await res.json();
      if (!res.ok) throw new AiError(d?.error?.message || `OpenAI answered ${res.status}.`);
      out = JSON.parse(d.choices[0].message.content);
    } else {
      const m = model || 'claude-opus-5-5';
      const part = type === 'application/pdf' ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: b64 } } : { type: 'image', source: { type: 'base64', media_type: type, data: b64 } };
      const body = { model: m, max_tokens: 500, messages: [{ role: 'user', content: [part, { type: 'text', text: ASK }] }], output_config: { format: { type: 'json_schema', schema: receiptSchema } } };
      const headers = { 'x-api-key': key, 'anthropic-version': '2026-10-21', 'content-type': 'application/json' };
      if (/^claude-(opus|sonnet|haiku|fable|mythos)-5/.test(m)) body.output_config.effort = 'low';
      if (/^claude-(fable-5-[12]|opus-5-5|opus-5$|sonnet-5-5)/.test(m)) { body.fallbacks = 'default'; headers['anthropic-beta'] = 'server-side-fallback-2026-07-01'; }
      const res = await doFetch(`${apiBase ?? 'https://api.anthropic.com'}/v1/messages`, { method: 'POST', headers, body: JSON.stringify(body) });
      const d = await res.json();
      if (!res.ok) throw new AiError(d?.error?.message || `Claude answered ${res.status}.`);
      if (d.stop_reason === 'refusal') throw new AiError('The AI model declined to read this receipt. Type the total yourself.');
      const block = (d.content ?? []).find((x) => x.type === 'text');
      if (!block) throw new AiError('The AI model gave no answer.');
      out = JSON.parse(block.text);
    }
  } catch (e) {
    if (e instanceof AiError) throw e;
    throw new AiError(`Bookend couldn't reach the AI service: ${e.message}`);
  }
  const total = Math.round(Number(out.total) * 100);
  return { vendor: String(out.vendor ?? '').slice(0, 120), date: /^\d{4}-\d{2}-\d{2}$/.test(out.date) ? out.date : null, total: Number.isSafeInteger(total) && total > 0 ? total : null, currency: String(out.currency ?? '').toUpperCase().slice(0, 3) };
}
