/* The app's JSON API, apart from sign-in, files and the AI. The server uses it, and so does the
   demo on GitHub Pages, which runs this same code in the browser with a pretend disk. */
import { InputError } from './ledger.js';
import { importFile, csvColumns, cleanMapping } from './importers.js';
import { candidates } from './receipts.js';
import { months, monthSummary, trend } from './summary.js';

const ID = '([a-f0-9]{12})';
const RID = '([a-f0-9]{24})';
const R = (s) => new RegExp(`^${s.replace(/:id/g, ID).replace(/:rid/g, RID)}$`);

export function appState(ledger, today, extra = {}) {
  const s = ledger.settings;
  const list = months(ledger.txns);
  const current = list[0] ?? today.slice(0, 7);
  const key = extra.aiKey ?? s.ai.key;
  return {
    today,
    txns: ledger.txns, categories: ledger.categories, rules: ledger.rules, receipts: ledger.receipts, imports: ledger.imports, accounts: ledger.accounts,
    months: list,
    summaries: Object.fromEntries(list.slice(0, 24).map((m) => [m, monthSummary(ledger.txns, ledger.categories, m)])),
    trend: trend(ledger.txns, ledger.categories, current, 6),
    suggestions: Object.fromEntries(ledger.receipts.filter((r) => !r.txnId).map((r) => [r.id, candidates(r, ledger.txns).map((c) => ({ id: c.txn.id, score: c.score }))])),
    settings: {
      business: s.business, currency: s.currency, locale: s.locale, threshold: s.threshold, monthlyAiLimit: s.monthlyAiLimit,
      ai: { provider: extra.aiProviderFromServer ?? s.ai.provider, model: s.ai.model, hasKey: Boolean(key), keyFromServer: Boolean(extra.aiKeyFromServer) },
      aiUsed: ledger.usage.month === today.slice(0, 7) ? ledger.usage.calls : 0,
    },
    setup: { passwordSet: Boolean(extra.passwordSet), demo: Boolean(extra.demo) },
  };
}

/** Runs one API call. Returns { status, data }, or null if no route matches. */
export function handle(ledger, method, route, body) {
  let m;
  const is = (verb, pattern) => method === verb && (m = route.match(R(pattern)));
  const ok = (status = 200, data = {}) => ({ status, data });
  const b = body ?? {};

  if (is('PUT', '/api/settings')) { ledger.setSettings(b); return ok(); }

  if (is('POST', '/api/import/preview') || is('POST', '/api/import')) {
    const name = String(b.name ?? ''), text = String(b.text ?? '');
    if (!/\.(csv|txt|tsv|ofx|qfx|qbo)$/i.test(name)) throw new InputError('Bookend reads bank exports saved as CSV, OFX or QFX files.');
    const options = { mapping: cleanMapping(b.mapping), dateOrder: ['MDY', 'DMY'].includes(b.dateOrder) ? b.dateOrder : undefined, decimalComma: typeof b.decimalComma === 'boolean' ? b.decimalComma : undefined };
    let parsed;
    try { parsed = importFile(name, text, options); } catch (e) {
      // The preview still shows the columns, so you can choose them yourself.
      if (route.endsWith('/preview') && !/ofx|qfx|qbo/i.test(name)) return ok(200, { preview: { error: e.message, ...csvColumns(text), transactions: [], total: 0 } });
      throw new InputError(e.message);
    }
    if (route.endsWith('/preview')) return ok(200, { preview: { ...parsed, transactions: parsed.transactions.slice(0, 8), total: parsed.transactions.length } });
    const imp = ledger.addImport(b.account, b.name, parsed);
    const matched = ledger.matchAll();
    return ok(201, { imported: { ...imp, matched } });
  }
  if (is('DELETE', '/api/imports/:id')) { ledger.deleteImport(m[1]); return ok(); }

  if (is('PUT', '/api/txns/:id')) {
    if (b.category !== undefined) return ok(200, { alsoSorted: ledger.setCategory(m[1], b.category || null, { note: b.note, sameForPayee: b.sameForPayee !== false }) });
    if (b.note !== undefined) { const t = ledger.txn(m[1]); t.note = String(b.note).slice(0, 300); ledger.save(); }
    return ok();
  }
  if (is('POST', '/api/txns/:id/confirm')) { ledger.confirm(m[1]); return ok(); }
  if (is('POST', '/api/txns/confirm-all')) {
    const ids = Array.isArray(b.ids) ? b.ids : [];
    for (const id of ids) { const t = ledger.txns.find((x) => x.id === id && x.status === 'sorted' && x.settledBy === 'ai'); if (t) t.settledBy = 'you'; }
    ledger.save();
    return ok();
  }

  if (is('POST', '/api/rules')) { const r = ledger.addRule(b); return ok(201, { applied: r.applied }); }
  if (is('DELETE', '/api/rules/:id')) { ledger.deleteRule(m[1]); return ok(); }

  if (is('POST', '/api/categories')) return ok(201, { id: ledger.addCategory(b).id });
  if ((m = route.match(/^\/api\/categories\/([a-z0-9-]{1,70})$/))) {
    if (method === 'PUT') { ledger.renameCategory(m[1], b.name); return ok(); }
    if (method === 'DELETE') { ledger.deleteCategory(m[1]); return ok(); }
  }

  if (is('PUT', '/api/receipts/:rid')) { ledger.updateReceipt(m[1], b); return ok(); }
  if (is('DELETE', '/api/receipts/:rid')) { ledger.deleteReceipt(m[1]); return ok(); }
  if (is('POST', '/api/receipts/:rid/match')) { if (b.txnId) ledger.matchReceipt(m[1], String(b.txnId)); else ledger.unmatchReceipt(m[1]); return ok(); }
  return null;
}

export { InputError };
