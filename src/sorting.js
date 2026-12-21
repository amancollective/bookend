// Sorting new transactions: your rules and past choices first, then the AI model for new payees
// (if you added a key), and anything left becomes a question for you.
import { askAi, AiError, payeeKey } from './categorise.js';

const BATCH = 25;

/** Past choices to show the AI model: one per payee, the ones you made yourself, newest first. */
export function examples(txns, n = 30) {
  const seen = new Set();
  const out = [];
  for (const t of txns) {
    if (t.status !== 'sorted' || t.settledBy === 'ai') continue;
    const k = payeeKey(t.desc);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push({ desc: t.desc, amount: t.amount, category: t.category });
    if (out.length >= n) break;
  }
  return out;
}

/** ai: { provider, key, model, fetch, apiBase } or null. Returns what happened, in counts. */
export async function sortNew(ledger, ai) {
  const before = ledger.txns.filter((t) => t.status === 'new').length;
  const unknown = ledger.sortKnown();
  const result = { fromYourData: before - unknown.length, byAi: 0, questions: 0, error: '' };
  if (unknown.length && ai?.key) {
    const batches = [];
    for (let i = 0; i < unknown.length; i += BATCH) batches.push(unknown.slice(i, i + BATCH));
    const allowed = ledger.aiAllowance(batches.length);
    if (allowed < batches.length) result.error = `You've used this month's ${ledger.settings.monthlyAiLimit} AI requests, so the rest are waiting for you. You can raise the limit in Settings.`;
    const input = { business: ledger.settings.business, categories: ledger.categories, examples: examples(ledger.txns) };
    for (const batch of batches.slice(0, allowed)) {
      try {
        const answers = await askAi(ai, { ...input, txns: batch.map((t) => ({ id: t.id, date: t.date, desc: t.desc, amount: t.amount })) });
        ledger.countAi(1);
        ledger.applyAi(Array.isArray(answers) ? answers : []);
      } catch (e) {
        if (!(e instanceof AiError)) throw e;
        result.error = e.message;
        break;
      }
    }
    result.byAi = unknown.filter((t) => t.status === 'sorted').length;
  }
  ledger.askRest();
  result.questions = unknown.filter((t) => t.status === 'question').length;
  return result;
}
