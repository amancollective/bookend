// Sorting transactions into categories: first by your own rules and past choices, and only
// then, for payees Bookend hasn't seen, by asking an AI model with your own key. Anything it
// can't be sure of becomes a question for you.

export const DEFAULT_CATEGORIES = [
  { id: 'sales', name: 'Sales', kind: 'income' },
  { id: 'other-income', name: 'Other income', kind: 'income' },
  { id: 'cost-of-goods', name: 'Cost of goods', kind: 'expense' },
  { id: 'payroll', name: 'Payroll', kind: 'expense' },
  { id: 'rent', name: 'Rent', kind: 'expense' },
  { id: 'utilities', name: 'Utilities', kind: 'expense' },
  { id: 'marketing', name: 'Marketing', kind: 'expense' },
  { id: 'software', name: 'Software', kind: 'expense' },
  { id: 'office', name: 'Office supplies', kind: 'expense' },
  { id: 'travel', name: 'Travel', kind: 'expense' },
  { id: 'meals', name: 'Meals', kind: 'expense' },
  { id: 'fees', name: 'Bank and card fees', kind: 'expense' },
  { id: 'insurance', name: 'Insurance', kind: 'expense' },
  { id: 'professional', name: 'Professional fees', kind: 'expense' },
  { id: 'equipment', name: 'Equipment', kind: 'expense' },
  { id: 'taxes', name: 'Taxes and licences', kind: 'expense' },
  { id: 'transfer', name: 'Transfers and owner money', kind: 'transfer' },
  { id: 'personal', name: 'Personal (not the business)', kind: 'personal' },
];

const NOISE = /\b(pos|purchase|debit|credit|card|visa|mastercard|mc|recurring|payment|pymt|pmt|ach|online|transfer|xfer|ref|trn|txn|auth|pending|sq|tst|dd|so|bacs|fpi|fpo|contactless|apple ?pay|google ?pay|www|com|inc|llc|ltd)\b/g;
/** A short key for a payee, so "SQ *NORTHSIDE COFFEE 0423 SEATTLE WA" and "NORTHSIDE COFFEE #12" match. */
export function payeeKey(desc) {
  const s = String(desc ?? '').toLowerCase()
    .replace(/\s·\s.*$/, '')           // keep the first part when Bookend joined name and memo
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[*#]/g, ' ')
    .replace(/\b\d[\d\-/.:]*\b/g, ' ')   // numbers, dates, card endings
    .replace(/[^a-z& ]+/g, ' ')
    .replace(NOISE, ' ')
    .replace(/\b(\w{2}) ?$/, (m, st) => (/^(al|ak|az|ar|ca|co|ct|de|fl|ga|hi|id|il|in|ia|ks|ky|la|me|md|ma|mi|mn|ms|mo|mt|ne|nv|nh|nj|nm|ny|nc|nd|oh|ok|or|pa|ri|sc|sd|tn|tx|ut|vt|va|wa|wv|wi|wy|uk|us)$/.test(st) ? '' : m))
    .replace(/\s+/g, ' ').trim();
  return s.split(' ').filter((w) => w.length > 1).slice(0, 2).join(' ') || s.slice(0, 20);
}

/**
 * The category Bookend is sure of from your own data, or null.
 * rules: [{ match (lowercase text the description contains), category }] that you made.
 * history: transactions you already settled.
 */
export function fromRules(txn, rules, history) {
  const d = String(txn.desc).toLowerCase();
  const rule = rules.find((r) => r.match && d.includes(r.match.toLowerCase()) && (r.direction === undefined || r.direction === 'any' || (r.direction === 'in') === (txn.amount > 0)));
  if (rule) return { category: rule.category, source: 'rule', ruleId: rule.id };
  const key = payeeKey(txn.desc);
  if (!key) return null;
  const same = history.filter((h) => h.category && h.settledBy !== 'ai' && payeeKey(h.desc) === key && Math.sign(h.amount) === Math.sign(txn.amount));
  if (!same.length) return null;
  const counts = {};
  for (const h of same) counts[h.category] = (counts[h.category] ?? 0) + 1;
  const [best, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  // One past choice is enough when it's the only one; mixed history means asking.
  if (n === same.length) return { category: best, source: 'history' };
  return null;
}

const schema = (categories) => ({
  type: 'object',
  additionalProperties: false,
  required: ['answers'],
  properties: {
    answers: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['id', 'category', 'confidence', 'question'],
        properties: {
          id: { type: 'string' },
          category: { type: 'string', enum: categories.map((c) => c.id) },
          confidence: { type: 'number' },
          question: { type: 'string' },
        },
      },
    },
  },
});

export function prompt({ business, categories, examples, txns }) {
  return [
    `You sort a small business's bank transactions into its categories for bookkeeping.${business ? ` The business: ${business}.` : ''}`,
    'Categories (id: name, kind):',
    ...categories.map((c) => `- ${c.id}: ${c.name} (${c.kind})`),
    examples.length ? 'How the owner sorted some past transactions:' : '',
    ...examples.map((e) => `- "${e.desc}" ${(e.amount / 100).toFixed(2)} -> ${e.category}`),
    'For each transaction below, give the most likely category id and your confidence from 0 to 1. Money in is positive. Use a confidence under 0.8 when the payee could plausibly be personal, or could fit more than one category. In question, write one short plain question the owner could answer to settle it (such as "Was this for the business?"), or an empty string when you are sure.',
    'Transactions (id | date | description | amount):',
    ...txns.map((t) => `${t.id} | ${t.date} | ${t.desc} | ${(t.amount / 100).toFixed(2)}`),
  ].filter(Boolean).join('\n');
}

export class AiError extends Error {}

/** Asks the AI model about up to 25 transactions. Returns [{ id, category, confidence, question }]. */
export async function askAi({ provider, key, model, fetch: doFetch = fetch, apiBase }, input) {
  if (!key) throw new AiError('Add an AI key in Settings to have new payees sorted for you.');
  const text = prompt(input);
  const sch = schema(input.categories);
  let res, data;
  try {
    if (provider === 'openai') {
      res = await doFetch(`${apiBase ?? 'https://api.openai.com'}/v1/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: model || 'gpt-4o-mini', messages: [{ role: 'user', content: text }], response_format: { type: 'json_schema', json_schema: { name: 'categories', strict: true, schema: sch } } }),
      });
      data = await res.json();
      if (!res.ok) throw new AiError(data?.error?.message || `OpenAI answered ${res.status}.`);
      return JSON.parse(data.choices[0].message.content).answers;
    }
    const m = model || 'claude-opus-5-5';
    const body = { model: m, max_tokens: 4000, messages: [{ role: 'user', content: text }], output_config: { format: { type: 'json_schema', schema: sch } } };
    const headers = { 'x-api-key': key, 'anthropic-version': '2026-10-21', 'content-type': 'application/json' };
    if (/^claude-(opus|sonnet|haiku|fable|mythos)-5/.test(m)) body.output_config.effort = 'low';
    if (/^claude-(fable-5-[12]|opus-5-5|opus-5$|sonnet-5-5)/.test(m)) { body.fallbacks = 'default'; headers['anthropic-beta'] = 'server-side-fallback-2026-07-01'; }
    res = await doFetch(`${apiBase ?? 'https://api.anthropic.com'}/v1/messages`, { method: 'POST', headers, body: JSON.stringify(body) });
    data = await res.json();
    if (!res.ok) throw new AiError(data?.error?.message || `Claude answered ${res.status}.`);
    if (data.stop_reason === 'refusal') throw new AiError('The AI model declined to sort these. They\'re waiting for you instead.');
    const block = (data.content ?? []).find((b) => b.type === 'text');
    if (!block) throw new AiError('The AI model gave no answer.');
    return JSON.parse(block.text).answers;
  } catch (e) {
    if (e instanceof AiError) throw e;
    throw new AiError(`Bookend couldn't reach the AI service: ${e.message}`);
  }
}
