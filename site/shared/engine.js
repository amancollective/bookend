// Made from src/ by scripts/build-engine.mjs. Don't edit this copy; run "npm run build".
(function () {
'use strict';
var disk = new Map();
var nodeFs = {
  mkdirSync: function () {},
  writeFileSync: function (f, data) { disk.set(f, data); },
  renameSync: function (a, b) { disk.set(b, disk.get(a)); disk.delete(a); },
  readFileSync: function (f) { if (!disk.has(f)) { var e = new Error('missing'); e.code = 'ENOENT'; throw e; } return disk.get(f); },
  rmSync: function (f) { disk.delete(f); },
};
var nodePath = {
  join: function () { return Array.prototype.slice.call(arguments).join('/'); },
  basename: function (p) { return String(p).split(/[\\/]/).pop(); },
  extname: function (p) { var b = nodePath.basename(p), i = b.lastIndexOf('.'); return i > 0 ? b.slice(i) : ''; },
};
function quickHash(s) {
  var out = '';
  for (var seed = 0; seed < 3; seed++) {
    var h = (0x811c9dc5 ^ (seed * 0x9e3779b9)) >>> 0;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    out += h.toString(16).padStart(8, '0');
  }
  return out;
}
var nodeCrypto = {
  randomBytes: function (n) {
    var a = crypto.getRandomValues(new Uint8Array(n));
    return { toString: function (enc) {
      if (enc === 'hex') return Array.from(a, function (x) { return x.toString(16).padStart(2, '0'); }).join('');
      return btoa(String.fromCharCode.apply(null, a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    } };
  },
};
nodeCrypto.createHash = function () { var text = ''; return { update: function (s) { text += s; return this; }, digest: function () { return quickHash(text); } }; };
var process = { pid: 1 };
var mods = {};
mods.categorise = (function () {
// Sorting transactions into categories: first by your own rules and past choices, and only
// then, for payees Bookend hasn't seen, by asking an AI model with your own key. Anything it
// can't be sure of becomes a question for you.

const DEFAULT_CATEGORIES = [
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
function payeeKey(desc) {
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
function fromRules(txn, rules, history) {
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

function prompt({ business, categories, examples, txns }) {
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

class AiError extends Error {}

/** Asks the AI model about up to 25 transactions. Returns [{ id, category, confidence, question }]. */
async function askAi({ provider, key, model, fetch: doFetch = fetch, apiBase }, input) {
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

return { DEFAULT_CATEGORIES, payeeKey, fromRules, prompt, AiError, askAi };
})();
mods.importers = (function () {
// Reads bank exports: CSV files in the many layouts banks use, and OFX/QFX files.
// Every amount comes back in whole cents: money in is positive, money out negative.

/** Splits CSV text into rows of fields. Handles quotes, doubled quotes and line breaks in quotes. */
function parseCsv(text, delimiter) {
  const src = String(text).replace(/^\uFEFF/, '');
  const d = delimiter ?? guessDelimiter(src);
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === d) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows.map((r) => r.map((x) => x.trim()));
}
function guessDelimiter(text) {
  const first = text.split(/\r?\n/).slice(0, 5).join('\n');
  const count = (ch) => first.split(ch).length;
  return [',', ';', '\t', '|'].sort((a, b) => count(b) - count(a))[0];
}

/** An amount in cents from bank text: $1,234.56  (1,234.56)  -12,50  12.00-  1.234,56 € */
function parseMoney(raw, { decimalComma } = {}) {
  let s = String(raw ?? '').trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/-\s*$/.test(s)) { neg = true; s = s.replace(/-\s*$/, ''); }
  if (/^[^\d]*-/.test(s)) neg = !neg;
  if (/\b(DR|debit)\b/i.test(s)) neg = true;
  s = s.replace(/[^\d.,]/g, '');
  if (!/\d/.test(s)) return null;
  const comma = decimalComma ?? /,\d{1,2}$/.test(s);
  if (comma) s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(/,/g, '');
  if (!/^\d*\.?\d*$/.test(s)) return null;
  const cents = Math.round(Number(s) * 100);
  if (!Number.isSafeInteger(cents)) return null;
  return neg ? -cents : cents;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const iso = (y, m, d) => {
  if (y < 100) y += 2000;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
};
/** A date as YYYY-MM-DD. order is 'MDY' or 'DMY' for dates like 03/04/2027. */
function parseDate(raw, order = 'MDY') {
  const s = String(raw ?? '').trim();
  let m;
  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) return iso(+m[1], +m[2], +m[3]);
  if ((m = s.match(/^(\d{4})(\d{2})(\d{2})/))) return iso(+m[1], +m[2], +m[3]);
  if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/))) return order === 'DMY' ? iso(+m[3], +m[2], +m[1]) : iso(+m[3], +m[1], +m[2]);
  if ((m = s.match(/^(\d{1,2})[ -]([A-Za-z]{3,9})[ -,]*(\d{2,4})/)) && MONTHS[m[2].slice(0, 3).toLowerCase()]) return iso(+m[3], MONTHS[m[2].slice(0, 3).toLowerCase()], +m[1]);
  if ((m = s.match(/^([A-Za-z]{3,9})\.? (\d{1,2}),? (\d{4})/)) && MONTHS[m[1].slice(0, 3).toLowerCase()]) return iso(+m[3], MONTHS[m[1].slice(0, 3).toLowerCase()], +m[2]);
  return null;
}
/** Whether a column of dates is day-first: true if any first number is over 12. */
function guessDateOrder(values) {
  for (const v of values) { const m = String(v).match(/^(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}/); if (m && +m[1] > 12) return 'DMY'; if (m && +m[2] > 12) return 'MDY'; }
  return 'MDY';
}

const HEAD = {
  date: /^(transaction |trans\.? |posting |posted |booking |value )?date$|^date posted$|^buchungstag$|^datum$/i,
  desc: /^(description|details|payee|name|merchant|narrative|transaction details|memo|reference|beneficiary|counterparty|omschrijving)$/i,
  amount: /^(amount|transaction amount|amount \(\w+\)|value|betrag|bedrag)$/i,
  debit: /^(debit|debits|withdrawal|withdrawals|money out|paid out|out|debit amount)$/i,
  credit: /^(credit|credits|deposit|deposits|money in|paid in|in|credit amount)$/i,
  type: /^(type|transaction type|dr\/cr|debit\/credit|cr\/dr)$/i,
  ref: /^(id|transaction id|reference number|ref|fitid|check number|cheque number)$/i,
};

/** Works out which column is which from the header row. Returns null where it can't tell. */
function guessMapping(header) {
  const find = (re, not = []) => header.findIndex((h, i) => re.test(h.trim()) && !not.includes(i));
  const m = { date: find(HEAD.date), amount: find(HEAD.amount), debit: find(HEAD.debit), credit: find(HEAD.credit), type: find(HEAD.type), ref: find(HEAD.ref) };
  const descs = header.map((h, i) => (HEAD.desc.test(h.trim()) ? i : -1)).filter((i) => i >= 0 && i !== m.ref);
  m.desc = descs;
  if (m.date < 0) m.date = header.findIndex((h) => /date/i.test(h));
  if (m.amount < 0 && m.debit < 0) m.amount = header.findIndex((h) => /amount/i.test(h));
  if (!m.desc.length) m.desc = header.map((h, i) => (/desc|payee|merchant|name|memo|detail/i.test(h) ? i : -1)).filter((i) => i >= 0);
  return m;
}

// Some banks put a few lines of account details before the header: find the first row that looks like one.
function headerRow(rows) {
  const h = rows.findIndex((r) => r.some((c) => HEAD.date.test(c) || /date/i.test(c)) && r.some((c) => /amount|debit|credit|withdrawal|deposit|betrag|bedrag|money/i.test(c)));
  return h < 0 ? 0 : h;
}

/** The header row of a CSV file and a few rows under it, so you can choose the columns yourself. */
function csvColumns(text) {
  const rows = parseCsv(text);
  const h = headerRow(rows);
  return { header: rows[h] ?? [], sample: rows.slice(h + 1, h + 4) };
}

/** A mapping sent by the app, made safe: column numbers or -1. */
function cleanMapping(m) {
  if (!m || typeof m !== 'object') return undefined;
  const col = (v) => (Number.isInteger(v) && v >= 0 && v < 200 ? v : -1);
  return { date: col(m.date), amount: col(m.amount), debit: col(m.debit), credit: col(m.credit), type: col(m.type), ref: col(m.ref), desc: Array.isArray(m.desc) ? m.desc.map(col).filter((i) => i >= 0).slice(0, 4) : [] };
}

/**
 * Turns a bank's CSV export into transactions. mapping can be given (from the app) or is guessed.
 * Returns { transactions, mapping, dateOrder, skipped, header }.
 */
function importCsv(text, { mapping, dateOrder, decimalComma } = {}) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error('That file has no transactions in it.');
  const h = headerRow(rows);
  const header = rows[h];
  const map = mapping ?? guessMapping(header);
  if (map.date < 0 || (map.amount < 0 && map.debit < 0 && map.credit < 0)) throw new Error('Bookend couldn\'t find the date and amount columns. Choose them yourself.');
  const body = rows.slice(h + 1).filter((r) => r.length >= Math.min(header.length, 2));
  const order = dateOrder ?? guessDateOrder(body.map((r) => r[map.date]));
  const comma = decimalComma ?? body.some((r) => /^\(?-?[^\d]*[\d.]*\d,\d{2}\)?$/.test(r[map.amount >= 0 ? map.amount : map.debit] ?? '') && !/\.\d{2}$/.test(r[map.amount >= 0 ? map.amount : map.debit] ?? ''));
  const out = [];
  let skipped = 0;
  for (const r of body) {
    const date = parseDate(r[map.date], order);
    let amount = null;
    if (map.amount >= 0 && r[map.amount] !== '') amount = parseMoney(r[map.amount], { decimalComma: comma });
    else {
      const dr = map.debit >= 0 ? parseMoney(r[map.debit], { decimalComma: comma }) : null;
      const cr = map.credit >= 0 ? parseMoney(r[map.credit], { decimalComma: comma }) : null;
      if (dr) amount = -Math.abs(dr);
      else if (cr) amount = Math.abs(cr);
    }
    if (amount !== null && map.type >= 0 && /^(d|dr|debit|withdrawal)$/i.test(r[map.type] ?? '')) amount = -Math.abs(amount);
    if (amount !== null && map.type >= 0 && /^(c|cr|credit|deposit)$/i.test(r[map.type] ?? '')) amount = Math.abs(amount);
    const desc = map.desc.map((i) => r[i]).filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(' · ');
    if (!date || amount === null || amount === 0) { skipped++; continue; }
    out.push({ date, desc: desc.slice(0, 300) || '(no description)', amount, ref: map.ref >= 0 ? (r[map.ref] ?? '').slice(0, 80) : '' });
  }
  if (!out.length) throw new Error('Bookend couldn\'t read any transactions from that file. Check the date and amount columns.');
  return { transactions: out, mapping: map, dateOrder: order, decimalComma: comma, skipped, header };
}

/** Reads an OFX or QFX file (SGML or XML style). */
function importOfx(text) {
  const s = String(text);
  if (!/<OFX>/i.test(s)) throw new Error('That isn\'t an OFX or QFX file.');
  const tag = (block, name) => { const m = block.match(new RegExp(`<${name}>([^<\\r\\n]*)`, 'i')); return m ? m[1].trim() : ''; };
  const out = [];
  let skipped = 0;
  for (const m of s.matchAll(/<STMTTRN>([\s\S]*?)(?:<\/STMTTRN>|(?=<STMTTRN>)|<\/BANKTRANLIST>)/gi)) {
    const b = m[1];
    const date = parseDate(tag(b, 'DTPOSTED'));
    const amount = parseMoney(tag(b, 'TRNAMT'), { decimalComma: /,\d{1,2}$/.test(tag(b, 'TRNAMT')) });
    const name = tag(b, 'NAME'), memo = tag(b, 'MEMO');
    if (!date || !amount) { skipped++; continue; }
    out.push({ date, desc: [name, memo].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(' · ').slice(0, 300) || '(no description)', amount, ref: tag(b, 'FITID').slice(0, 80) });
  }
  if (!out.length) throw new Error('Bookend couldn\'t find any transactions in that file.');
  return { transactions: out, skipped };
}

/** Picks the right reader from the file name and contents. */
function importFile(name, text, options = {}) {
  if (/\.(ofx|qfx|qbo)$/i.test(name) || /<OFX>/i.test(String(text).slice(0, 2000))) return importOfx(text);
  return importCsv(text, options);
}

return { parseCsv, parseMoney, parseDate, guessDateOrder, guessMapping, csvColumns, cleanMapping, importCsv, importOfx, importFile };
})();
mods.receipts = (function () {
// Receipts: reading the vendor, date and total (by hand, or with your AI key), and matching
// each receipt to the bank transaction it belongs to.
const { AiError } = mods.categorise;
const { payeeKey } = mods.categorise;

const RECEIPT_TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.pdf': 'application/pdf' };
const MAX_RECEIPT = 10 * 1048576;

const days = (a, b) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 864e5);
const words = (s) => new Set(String(s ?? '').toLowerCase().replace(/[^a-z& ]+/g, ' ').split(/\s+/).filter((w) => w.length > 2));

/**
 * How well a receipt fits a transaction, from 0 to 1. The amount has to match to the cent
 * (or within 1% for card tips and currency rounding); the date has to be close; the vendor helps.
 */
function matchScore(receipt, txn) {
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
function candidates(receipt, txns, { limit = 5 } = {}) {
  return txns.filter((t) => !t.receiptId || t.receiptId === receipt.id)
    .map((t) => ({ txn: t, score: matchScore(receipt, t) }))
    .filter((c) => c.score >= 0.4)
    .sort((a, b) => b.score - a.score || Math.abs(days(a.txn.date, receipt.date ?? a.txn.date)) - Math.abs(days(b.txn.date, receipt.date ?? b.txn.date)))
    .slice(0, limit);
}

/** The transaction to match automatically: one clear winner with the exact amount and a close date. */
function autoMatch(receipt, txns) {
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
async function readReceipt({ provider, key, model, fetch: doFetch = fetch, apiBase }, { data, type, name }) {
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

return { RECEIPT_TYPES, MAX_RECEIPT, matchScore, candidates, autoMatch, readReceipt };
})();
mods.ledger = (function () {
// Transactions, categories, rules, receipts and settings, kept in the data folder:
// bookend.json for the books, config.json for settings and the AI key, receipts/ for files.
const fs = nodeFs;
const path = nodePath;
const crypto = nodeCrypto;
const { DEFAULT_CATEGORIES, fromRules, payeeKey } = mods.categorise;
const { autoMatch, RECEIPT_TYPES, MAX_RECEIPT } = mods.receipts;

class InputError extends Error {}
const newId = () => crypto.randomBytes(6).toString('hex');
const line = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const slug = (s) => line(s, 60).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'category';

function writeJson(file, data, mode) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), mode ? { mode } : undefined);
  fs.renameSync(tmp, file);
}
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}

const DEFAULT_SETTINGS = { business: '', currency: 'USD', locale: 'en-US', ai: { provider: 'anthropic', key: '', model: '' }, threshold: 0.8, monthlyAiLimit: 200 };

class Ledger {
  constructor(dir, { now = () => Date.now() } = {}) {
    this.dir = dir;
    this.now = now;
    this.receiptsDir = path.join(dir, 'receipts');
    fs.mkdirSync(this.receiptsDir, { recursive: true });
    this.file = path.join(dir, 'bookend.json');
    this.configFile = path.join(dir, 'config.json');
    const d = readJson(this.file, {});
    this.txns = d.txns ?? [];
    this.categories = d.categories ?? DEFAULT_CATEGORIES.map((c) => ({ ...c }));
    this.rules = d.rules ?? [];
    this.receipts = d.receipts ?? [];
    this.imports = d.imports ?? [];
    this.accounts = d.accounts ?? ['Business account'];
    const c = readJson(this.configFile, {});
    this.settings = { ...DEFAULT_SETTINGS, ...c, ai: { ...DEFAULT_SETTINGS.ai, ...c.ai } };
    this.usage = c.usage ?? { month: '', calls: 0 };
  }
  save() { writeJson(this.file, { txns: this.txns, categories: this.categories, rules: this.rules, receipts: this.receipts, imports: this.imports, accounts: this.accounts }); }
  saveConfig() { writeJson(this.configFile, { ...this.settings, usage: this.usage }, 0o600); }
  iso() { return new Date(this.now()).toISOString(); }
  txn(id) { const t = this.txns.find((x) => x.id === id); if (!t) throw new InputError('That transaction isn\'t here any more.'); return t; }
  category(id) { return this.categories.find((c) => c.id === id) ?? null; }

  /* ----- importing ----- */
  /** Adds parsed transactions, skipping ones already imported. Returns { added, duplicates }. */
  addImport(account, fileName, parsed) {
    const acct = line(account, 60) || this.accounts[0];
    if (!this.accounts.includes(acct)) this.accounts.push(acct);
    const seen = new Set(this.txns.map((t) => t.hash));
    const inFile = {};
    const imp = { id: newId(), file: line(fileName, 120), account: acct, at: this.iso(), added: 0, duplicates: 0 };
    for (const r of parsed.transactions) {
      const base = [acct, r.date, r.amount, r.desc.toLowerCase(), r.ref].join('|');
      inFile[base] = (inFile[base] ?? 0) + 1; // two identical rows in one file are two transactions
      const hash = crypto.createHash('sha256').update(`${base}|${inFile[base]}`).digest('hex').slice(0, 24);
      if (seen.has(hash)) { imp.duplicates++; continue; }
      seen.add(hash);
      this.txns.push({ id: newId(), hash, account: acct, date: r.date, desc: r.desc, amount: r.amount, ref: r.ref ?? '', category: null, status: 'new', settledBy: null, confidence: null, question: '', suggestion: null, note: '', receiptId: null, importId: imp.id });
      imp.added++;
    }
    this.txns.sort((a, b) => b.date.localeCompare(a.date));
    this.imports.unshift(imp);
    this.save();
    return imp;
  }

  /* ----- sorting ----- */
  settled() { return this.txns.filter((t) => t.status === 'sorted'); }
  /** Sorts new transactions from your rules and past choices. Returns the ones still unknown. */
  sortKnown() {
    const history = this.settled();
    const unknown = [];
    for (const t of this.txns.filter((x) => x.status === 'new')) {
      const r = fromRules(t, this.rules, history);
      if (r && this.category(r.category)) Object.assign(t, { category: r.category, status: 'sorted', settledBy: r.source, confidence: 1 });
      else unknown.push(t);
    }
    this.save();
    return unknown;
  }
  /** Takes the AI model's answers: sure ones are sorted (and marked as the AI's), the rest become questions. */
  applyAi(answers) {
    for (const a of answers) {
      const t = this.txns.find((x) => x.id === a.id && x.status === 'new');
      if (!t || !this.category(a.category)) continue;
      const conf = Math.max(0, Math.min(1, Number(a.confidence) || 0));
      if (conf >= this.settings.threshold) Object.assign(t, { category: a.category, status: 'sorted', settledBy: 'ai', confidence: conf, suggestion: a.category, question: '' });
      else Object.assign(t, { status: 'question', suggestion: a.category, confidence: conf, question: line(a.question, 200) });
    }
    this.save();
  }
  /** Anything still new becomes a question for you. */
  askRest(reason = '') {
    for (const t of this.txns.filter((x) => x.status === 'new')) Object.assign(t, { status: 'question', question: t.question || reason });
    this.save();
  }
  aiAllowance(n) {
    const month = this.iso().slice(0, 7);
    if (this.usage.month !== month) this.usage = { month, calls: 0 };
    const left = this.settings.monthlyAiLimit - this.usage.calls;
    return Math.max(0, Math.min(n, left));
  }
  countAi(n) { this.usage.calls += n; this.saveConfig(); }

  /** You choose a category. Open questions about the same payee are settled the same way. */
  setCategory(id, category, { note, sameForPayee = true } = {}) {
    const t = this.txn(id);
    if (category !== null && !this.category(category)) throw new InputError('Choose one of your categories.');
    Object.assign(t, { category, status: category ? 'sorted' : 'question', settledBy: category ? 'you' : null, confidence: category ? 1 : null });
    if (note !== undefined) t.note = line(note, 300);
    let more = 0;
    if (category && sameForPayee) {
      const key = payeeKey(t.desc);
      for (const o of this.txns) {
        if (o !== t && ['question', 'new'].includes(o.status) && payeeKey(o.desc) === key && Math.sign(o.amount) === Math.sign(t.amount)) {
          Object.assign(o, { category, status: 'sorted', settledBy: 'history', confidence: 1 });
          more++;
        }
      }
    }
    this.save();
    return more;
  }
  /** You agree with the AI's sorting, so it counts as yours from now on. */
  confirm(id) { const t = this.txn(id); if (t.status !== 'sorted') throw new InputError('Choose a category first.'); t.settledBy = 'you'; this.save(); }

  /* ----- rules ----- */
  addRule({ match, category, direction = 'any' }) {
    const m = line(match, 80).toLowerCase();
    if (m.length < 3) throw new InputError('A rule needs at least 3 letters to look for, such as "gusto".');
    if (!this.category(category)) throw new InputError('Choose one of your categories.');
    if (!['any', 'in', 'out'].includes(direction)) throw new InputError('Choose money in, money out or either.');
    const r = { id: newId(), match: m, category, direction, createdAt: this.iso() };
    this.rules.push(r);
    // A new rule sorts what's waiting, never what you already settled.
    let applied = 0;
    for (const t of this.txns.filter((x) => ['new', 'question'].includes(x.status) || x.settledBy === 'ai')) {
      if (t.desc.toLowerCase().includes(m) && (direction === 'any' || (direction === 'in') === (t.amount > 0))) {
        Object.assign(t, { category, status: 'sorted', settledBy: 'rule', confidence: 1, question: '' });
        applied++;
      }
    }
    this.save();
    return { rule: r, applied };
  }
  deleteRule(id) { this.rules = this.rules.filter((r) => r.id !== id); this.save(); }

  /* ----- categories ----- */
  addCategory({ name, kind = 'expense' }) {
    const n = line(name, 60);
    if (!n) throw new InputError('Give the category a name.');
    if (!['income', 'expense', 'transfer', 'personal'].includes(kind)) throw new InputError('A category is income, expense, transfer or personal.');
    if (this.categories.some((c) => c.name.toLowerCase() === n.toLowerCase())) throw new InputError(`You already have ${n}.`);
    let id = slug(n);
    while (this.category(id)) id += '-2';
    const c = { id, name: n, kind };
    this.categories.push(c);
    this.save();
    return c;
  }
  renameCategory(id, name) {
    const c = this.category(id);
    if (!c) throw new InputError('That category isn\'t here any more.');
    const n = line(name, 60);
    if (!n) throw new InputError('Give the category a name.');
    c.name = n;
    this.save();
  }
  deleteCategory(id) {
    const used = this.txns.filter((t) => t.category === id).length + this.rules.filter((r) => r.category === id).length;
    if (used) throw new InputError(`That category is used ${used} times. Move those transactions first.`);
    this.categories = this.categories.filter((c) => c.id !== id);
    this.save();
  }

  /* ----- receipts ----- */
  static receiptType(name) {
    const ext = path.extname(String(name ?? '')).toLowerCase();
    if (!RECEIPT_TYPES[ext]) throw new InputError('Receipts can be photos (JPG, PNG, WebP) or PDFs.');
    return RECEIPT_TYPES[ext];
  }
  addReceipt(name, data, read = {}) {
    const type = Ledger.receiptType(name);
    if (!data?.length) throw new InputError('That file is empty.');
    if (data.length > MAX_RECEIPT) throw new InputError('Receipts can be up to 10 MB.');
    const r = { id: newId() + newId(), name: line(path.basename(String(name)), 120), type, size: data.length, addedAt: this.iso(), vendor: read.vendor ?? '', date: read.date ?? null, total: read.total ?? null, readBy: read.total ? 'ai' : null, txnId: null };
    fs.writeFileSync(path.join(this.receiptsDir, r.id), data, { mode: 0o600 });
    this.receipts.unshift(r);
    this.tryMatch(r);
    this.save();
    return r;
  }
  receipt(id) { const r = this.receipts.find((x) => x.id === id); if (!r) throw new InputError('That receipt isn\'t here any more.'); return r; }
  receiptFile(id) { return path.join(this.receiptsDir, this.receipt(id).id); }
  updateReceipt(id, { vendor, date, total }) {
    const r = this.receipt(id);
    if (vendor !== undefined) r.vendor = line(vendor, 120);
    if (date !== undefined) { if (date && !isDate(date)) throw new InputError('The date needs to look like 2027-03-14.'); r.date = date || null; }
    if (total !== undefined) { const n = Number(total); if (!Number.isSafeInteger(n) || n < 0) throw new InputError('The total needs to be an amount.'); r.total = n || null; }
    r.readBy = 'you';
    if (!r.txnId) this.tryMatch(r);
    this.save();
    return r;
  }
  tryMatch(r) {
    if (r.txnId || !r.total) return null;
    const t = autoMatch(r, this.txns);
    if (t) { r.txnId = t.id; t.receiptId = r.id; r.matchedBy = 'auto'; }
    return t;
  }
  /** Tries every unmatched receipt again, after an import. */
  matchAll() { let n = 0; for (const r of this.receipts.filter((x) => !x.txnId)) if (this.tryMatch(r)) n++; if (n) this.save(); return n; }
  matchReceipt(rid, tid) {
    const r = this.receipt(rid);
    const t = this.txn(tid);
    if (t.receiptId && t.receiptId !== r.id) throw new InputError('That transaction already has a receipt.');
    if (r.txnId) { const old = this.txns.find((x) => x.id === r.txnId); if (old) old.receiptId = null; }
    r.txnId = t.id; t.receiptId = r.id; r.matchedBy = 'you';
    this.save();
  }
  unmatchReceipt(rid) {
    const r = this.receipt(rid);
    const t = this.txns.find((x) => x.id === r.txnId);
    if (t) t.receiptId = null;
    r.txnId = null;
    this.save();
  }
  deleteReceipt(rid) {
    const r = this.receipt(rid);
    this.unmatchReceipt(rid);
    fs.rmSync(path.join(this.receiptsDir, r.id), { force: true });
    this.receipts = this.receipts.filter((x) => x !== r);
    this.save();
  }

  deleteImport(id) {
    const imp = this.imports.find((i) => i.id === id);
    if (!imp) throw new InputError('That import isn\'t here any more.');
    for (const t of this.txns.filter((x) => x.importId === id && x.receiptId)) { const r = this.receipts.find((x) => x.id === t.receiptId); if (r) r.txnId = null; }
    this.txns = this.txns.filter((t) => t.importId !== id);
    this.imports = this.imports.filter((i) => i !== imp);
    this.save();
  }

  setSettings(input = {}) {
    const s = this.settings;
    if (input.business !== undefined) s.business = line(input.business, 300);
    if (input.currency !== undefined) { const c = String(input.currency).toUpperCase(); try { new Intl.NumberFormat('en', { style: 'currency', currency: c }); } catch { throw new InputError('Choose a currency such as USD, GBP or EUR.'); } if (!/^[A-Z]{3}$/.test(c)) throw new InputError('Choose a currency such as USD, GBP or EUR.'); s.currency = c; }
    if (input.locale !== undefined) { try { new Intl.NumberFormat(String(input.locale)); } catch { throw new InputError('Choose a number style from the list.'); } s.locale = line(input.locale, 20) || 'en-US'; }
    if (input.threshold !== undefined) { const n = Number(input.threshold); if (!(n >= 0.5 && n <= 1)) throw new InputError('How sure the AI has to be is from 0.5 to 1.'); s.threshold = n; }
    if (input.monthlyAiLimit !== undefined) { const n = Number(input.monthlyAiLimit); if (!Number.isInteger(n) || n < 0 || n > 100000) throw new InputError('The monthly limit is a whole number of AI requests.'); s.monthlyAiLimit = n; }
    if (input.ai) {
      if (input.ai.provider !== undefined) { if (!['anthropic', 'openai'].includes(input.ai.provider)) throw new InputError('Choose Claude or OpenAI.'); s.ai.provider = input.ai.provider; }
      if (input.ai.model !== undefined) s.ai.model = line(input.ai.model, 80);
      if (input.ai.key !== undefined) { const k = String(input.ai.key).trim(); if (k && !/^[A-Za-z0-9_\-.]{20,300}$/.test(k)) throw new InputError('That doesn\'t look like an API key.'); s.ai.key = k; }
    }
    this.saveConfig();
  }
}

return { InputError, DEFAULT_SETTINGS, Ledger };
})();
mods.summary = (function () {
// The monthly summary and the files for your accountant.

const kindOf = (categories) => Object.fromEntries(categories.map((c) => [c.id, c]));
const monthOf = (date) => String(date).slice(0, 7);

/** Months that have transactions, newest first. */
function months(txns) {
  return [...new Set(txns.map((t) => monthOf(t.date)))].sort().reverse();
}

/**
 * One month at a glance: money in and out by category, what's left over, what still needs you,
 * and how many spends have a receipt. Transfers and personal spending are shown apart and left
 * out of the profit figures.
 */
function monthSummary(txns, categories, month, { receiptFrom = 7500 } = {}) {
  const cats = kindOf(categories);
  const inMonth = txns.filter((t) => monthOf(t.date) === month);
  const lines = {};
  let income = 0, spending = 0, transfers = 0, personal = 0, unsorted = 0;
  for (const t of inMonth) {
    const c = t.status === 'sorted' ? cats[t.category] : null;
    if (!c) { unsorted += t.amount; continue; }
    if (c.kind === 'transfer') { transfers += t.amount; continue; }
    if (c.kind === 'personal') { personal += t.amount; continue; }
    const l = (lines[c.id] ??= { id: c.id, name: c.name, kind: c.kind, total: 0, count: 0 });
    l.total += t.amount;
    l.count++;
    if (t.amount > 0) income += t.amount; else spending += -t.amount;
  }
  const byTotal = (a, b) => Math.abs(b.total) - Math.abs(a.total);
  const all = Object.values(lines);
  const needReceipt = inMonth.filter((t) => t.amount <= -receiptFrom && !(t.status === 'sorted' && ['transfer', 'personal'].includes(cats[t.category]?.kind)));
  return {
    month,
    count: inMonth.length,
    income, spending, net: income - spending,
    incomeLines: all.filter((l) => l.kind === 'income' || (l.kind !== 'expense' && l.total > 0)).sort(byTotal),
    expenseLines: all.filter((l) => !(l.kind === 'income' || (l.kind !== 'expense' && l.total > 0))).sort(byTotal),
    transfers, personal, unsorted,
    questions: inMonth.filter((t) => t.status !== 'sorted').length,
    byAi: inMonth.filter((t) => t.status === 'sorted' && t.settledBy === 'ai').length,
    receipts: { needed: needReceipt.length, have: needReceipt.filter((t) => t.receiptId).length, from: receiptFrom },
  };
}

/** The last n months' money in, money out and left over, oldest first, for the chart. */
function trend(txns, categories, latest, n = 6) {
  const out = [];
  let [y, m] = latest.split('-').map(Number);
  for (let i = 0; i < n; i++) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    const s = monthSummary(txns, categories, key);
    out.unshift({ month: key, income: s.income, spending: s.spending, net: s.net });
    if (--m === 0) { m = 12; y--; }
  }
  return out;
}

const cell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`; // a cell a spreadsheet would run as a formula
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const amount = (cents) => (cents / 100).toFixed(2);
const toCsv = (rows) => rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';

/** Every transaction in the range, with its category: the file to send your accountant. */
function transactionsCsv(txns, categories, { from = '0000-00-00', to = '9999-99-99', receipts = [] } = {}) {
  const cats = kindOf(categories);
  const rec = Object.fromEntries(receipts.map((r) => [r.id, r]));
  const rows = [['Date', 'Account', 'Description', 'Amount', 'Category', 'Type', 'Sorted by', 'Note', 'Receipt']];
  for (const t of [...txns].filter((x) => x.date >= from && x.date <= to).sort((a, b) => a.date.localeCompare(b.date))) {
    const c = t.status === 'sorted' ? cats[t.category] : null;
    rows.push([t.date, t.account, t.desc, amount(t.amount), c?.name ?? 'Not sorted yet', c?.kind ?? '', c ? ({ you: 'You', rule: 'Your rule', history: 'Your past choice', ai: 'AI' })[t.settledBy] ?? '' : '', t.note, t.receiptId ? rec[t.receiptId]?.name ?? 'yes' : '']);
  }
  return toCsv(rows);
}

/** The month's summary as a small table. */
function summaryCsv(summary) {
  const rows = [['Month', summary.month], [], ['Money in', 'Amount']];
  for (const l of summary.incomeLines) rows.push([l.name, amount(l.total)]);
  rows.push(['Total money in', amount(summary.income)], [], ['Money out', 'Amount']);
  for (const l of summary.expenseLines) rows.push([l.name, amount(-l.total)]);
  rows.push(['Total money out', amount(summary.spending)], [], ['Left over', amount(summary.net)], ['Transfers (not counted)', amount(summary.transfers)], ['Personal (not counted)', amount(summary.personal)]);
  if (summary.questions) rows.push(['Not sorted yet', `${summary.questions} transactions, ${amount(summary.unsorted)}`]);
  return toCsv(rows);
}

return { monthOf, months, monthSummary, trend, toCsv, transactionsCsv, summaryCsv };
})();
mods.sorting = (function () {
// Sorting new transactions: your rules and past choices first, then the AI model for new payees
// (if you added a key), and anything left becomes a question for you.
const { askAi, AiError, payeeKey } = mods.categorise;

const BATCH = 25;

/** Past choices to show the AI model: one per payee, the ones you made yourself, newest first. */
function examples(txns, n = 30) {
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
async function sortNew(ledger, ai) {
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

return { examples, sortNew };
})();
mods.api = (function () {
/* The app's JSON API, apart from sign-in, files and the AI. The server uses it, and so does the
   demo on GitHub Pages, which runs this same code in the browser with a pretend disk. */
const { InputError } = mods.ledger;
const { importFile, csvColumns, cleanMapping } = mods.importers;
const { candidates } = mods.receipts;
const { months, monthSummary, trend } = mods.summary;

const ID = '([a-f0-9]{12})';
const RID = '([a-f0-9]{24})';
const R = (s) => new RegExp(`^${s.replace(/:id/g, ID).replace(/:rid/g, RID)}$`);

function appState(ledger, today, extra = {}) {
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
function handle(ledger, method, route, body) {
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



return { appState, handle };
})();
window.BookendEngine = { Ledger: mods.ledger.Ledger, InputError: mods.ledger.InputError, handle: mods.api.handle, appState: mods.api.appState, sortNew: mods.sorting.sortNew, importFile: mods.importers.importFile, candidates: mods.receipts.candidates, transactionsCsv: mods.summary.transactionsCsv, summaryCsv: mods.summary.summaryCsv, monthSummary: mods.summary.monthSummary, RECEIPT_TYPES: mods.receipts.RECEIPT_TYPES, disk: disk };
})();
