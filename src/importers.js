// Reads bank exports: CSV files in the many layouts banks use, and OFX/QFX files.
// Every amount comes back in whole cents: money in is positive, money out negative.

/** Splits CSV text into rows of fields. Handles quotes, doubled quotes and line breaks in quotes. */
export function parseCsv(text, delimiter) {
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
export function parseMoney(raw, { decimalComma } = {}) {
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
export function parseDate(raw, order = 'MDY') {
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
export function guessDateOrder(values) {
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
export function guessMapping(header) {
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
export function csvColumns(text) {
  const rows = parseCsv(text);
  const h = headerRow(rows);
  return { header: rows[h] ?? [], sample: rows.slice(h + 1, h + 4) };
}

/** A mapping sent by the app, made safe: column numbers or -1. */
export function cleanMapping(m) {
  if (!m || typeof m !== 'object') return undefined;
  const col = (v) => (Number.isInteger(v) && v >= 0 && v < 200 ? v : -1);
  return { date: col(m.date), amount: col(m.amount), debit: col(m.debit), credit: col(m.credit), type: col(m.type), ref: col(m.ref), desc: Array.isArray(m.desc) ? m.desc.map(col).filter((i) => i >= 0).slice(0, 4) : [] };
}

/**
 * Turns a bank's CSV export into transactions. mapping can be given (from the app) or is guessed.
 * Returns { transactions, mapping, dateOrder, skipped, header }.
 */
export function importCsv(text, { mapping, dateOrder, decimalComma } = {}) {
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
export function importOfx(text) {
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
export function importFile(name, text, options = {}) {
  if (/\.(ofx|qfx|qbo)$/i.test(name) || /<OFX>/i.test(String(text).slice(0, 2000))) return importOfx(text);
  return importCsv(text, options);
}
