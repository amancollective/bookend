// The monthly summary and the files for your accountant.

const kindOf = (categories) => Object.fromEntries(categories.map((c) => [c.id, c]));
export const monthOf = (date) => String(date).slice(0, 7);

/** Months that have transactions, newest first. */
export function months(txns) {
  return [...new Set(txns.map((t) => monthOf(t.date)))].sort().reverse();
}

/**
 * One month at a glance: money in and out by category, what's left over, what still needs you,
 * and how many spends have a receipt. Transfers and personal spending are shown apart and left
 * out of the profit figures.
 */
export function monthSummary(txns, categories, month, { receiptFrom = 7500 } = {}) {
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
export function trend(txns, categories, latest, n = 6) {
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
export const toCsv = (rows) => rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';

/** Every transaction in the range, with its category: the file to send your accountant. */
export function transactionsCsv(txns, categories, { from = '0000-00-00', to = '9999-99-99', receipts = [] } = {}) {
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
export function summaryCsv(summary) {
  const rows = [['Month', summary.month], [], ['Money in', 'Amount']];
  for (const l of summary.incomeLines) rows.push([l.name, amount(l.total)]);
  rows.push(['Total money in', amount(summary.income)], [], ['Money out', 'Amount']);
  for (const l of summary.expenseLines) rows.push([l.name, amount(-l.total)]);
  rows.push(['Total money out', amount(summary.spending)], [], ['Left over', amount(summary.net)], ['Transfers (not counted)', amount(summary.transfers)], ['Personal (not counted)', amount(summary.personal)]);
  if (summary.questions) rows.push(['Not sorted yet', `${summary.questions} transactions, ${amount(summary.unsorted)}`]);
  return toCsv(rows);
}
