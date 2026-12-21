import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Ledger } from '../src/ledger.js';
import { importCsv } from '../src/importers.js';
import { payeeKey } from '../src/categorise.js';
import { matchScore, autoMatch, candidates } from '../src/receipts.js';
import { monthSummary, transactionsCsv, summaryCsv } from '../src/summary.js';
import { sortNew } from '../src/sorting.js';
import { BANK_CSV, fakeClaude } from './helpers.js';

const fresh = () => new Ledger(fs.mkdtempSync(path.join(os.tmpdir(), 'bookend-l-')), { now: () => Date.UTC(2027, 2, 25) });
const byDesc = (l, s) => l.txns.find((t) => t.desc.includes(s));

test('payee names are matched across the ways a bank writes them', () => {
  assert.equal(payeeKey('SQ *NORTHSIDE COFFEE 0423 SEATTLE WA'), payeeKey('NORTHSIDE COFFEE #12'));
  assert.notEqual(payeeKey('ADOBE *CREATIVE CLOUD'), payeeKey('OFFICE DEPOT #1123'));
});

test('importing the same file twice adds nothing the second time', () => {
  const l = fresh();
  assert.equal(l.addImport('Checking', 'march.csv', importCsv(BANK_CSV)).added, 8);
  const again = l.addImport('Checking', 'march.csv', importCsv(BANK_CSV));
  assert.equal(again.added, 0);
  assert.equal(again.duplicates, 8);
  assert.equal(l.txns.length, 8);
});

test('your choice sorts the same payee from then on, and a rule sorts what matches it', async () => {
  const l = fresh();
  l.addImport('Checking', 'march.csv', importCsv(BANK_CSV));
  await sortNew(l, null);
  assert.ok(l.txns.every((t) => t.status === 'question'));
  assert.equal(l.setCategory(byDesc(l, 'SQ *NORTHSIDE').id, 'meals'), 1, 'the other coffee shop visit is sorted too');
  assert.equal(byDesc(l, 'NORTHSIDE COFFEE #12').category, 'meals');
  const { applied } = l.addRule({ match: 'stripe transfer', category: 'sales', direction: 'in' });
  assert.equal(applied, 2);
  // Next month's file: known payees are sorted without asking.
  l.addImport('Checking', 'april.csv', importCsv('Date,Description,Amount\n04/02/2027,NORTHSIDE COFFEE #12,-7.10\n04/03/2027,STRIPE TRANSFER ST-1,500\n04/04/2027,NEW VENDOR LLC,-80\n'));
  const r = await sortNew(l, null);
  assert.deepEqual([r.fromYourData, r.questions], [2, 1]);
  assert.throws(() => l.addRule({ match: 'ab', category: 'sales' }), /3 letters/);
});

test('the AI model sorts new payees it is sure of, and asks about the rest', async () => {
  const l = fresh();
  l.addImport('Checking', 'march.csv', importCsv(BANK_CSV));
  const claude = fakeClaude({ sort: (t) => (/COFFEE/.test(t.desc) ? { category: 'meals', confidence: 0.55, question: 'Was this a business meal?' } : /GUSTO/.test(t.desc) ? { category: 'payroll', confidence: 0.97, question: '' } : { category: 'nonsense', confidence: 0.99, question: '' }) });
  const r = await sortNew(l, { provider: 'anthropic', key: 'sk-ant-test-0123456789abcdef', fetch: claude.fetch });
  assert.equal(r.byAi, 1);
  assert.equal(byDesc(l, 'GUSTO').settledBy, 'ai');
  assert.equal(byDesc(l, 'SQ *NORTHSIDE').status, 'question');
  assert.equal(byDesc(l, 'SQ *NORTHSIDE').question, 'Was this a business meal?');
  assert.equal(byDesc(l, 'ADOBE').status, 'question', 'an answer with a category that does not exist is ignored');
  assert.equal(claude.calls.length, 1);
  const req = claude.calls[0];
  assert.equal(req.body.model, 'claude-opus-5-5');
  assert.equal(req.body.output_config.format.type, 'json_schema');
  assert.equal(req.headers['anthropic-version'], '2026-10-21');
  // The AI's own choices are never used as examples or as history.
  l.addImport('Checking', 'april.csv', importCsv('Date,Description,Amount\n04/01/2027,GUSTO PAYROLL 9000,-4200\n'));
  const again = await sortNew(l, null);
  assert.equal(again.fromYourData, 0);
});

test('the monthly limit on AI requests is kept, and an AI error leaves questions', async () => {
  const l = fresh();
  l.setSettings({ monthlyAiLimit: 0 });
  l.addImport('Checking', 'march.csv', importCsv(BANK_CSV));
  const claude = fakeClaude();
  const r = await sortNew(l, { key: 'sk-ant-test-0123456789abcdef', fetch: claude.fetch });
  assert.equal(claude.calls.length, 0);
  assert.match(r.error, /this month's 0 AI requests/);
  l.setSettings({ monthlyAiLimit: 50 });
  const broken = fakeClaude({ fail: { status: 529, message: 'Overloaded' } });
  l.addImport('Checking', 'x.csv', importCsv('Date,Description,Amount\n03/30/2027,SOMETHING NEW,-5\n'));
  const r2 = await sortNew(l, { key: 'sk-ant-test-0123456789abcdef', fetch: broken.fetch });
  assert.equal(r2.error, 'Overloaded');
  assert.ok(l.txns.every((t) => t.status === 'question'));
});

test('receipts match the right transaction, allowing for a tip', () => {
  const l = fresh();
  l.addImport('Checking', 'march.csv', importCsv(BANK_CSV));
  const depot = byDesc(l, 'OFFICE DEPOT');
  assert.ok(matchScore({ total: 4250, date: '2027-03-08', vendor: 'Office Depot' }, depot) >= 0.85);
  assert.equal(autoMatch({ total: 4250, date: '2027-03-08', vendor: 'Office Depot' }, l.txns)?.id, depot.id);
  const tip = { total: 1500, date: '2027-03-02', vendor: 'Northside Coffee' };
  assert.equal(candidates(tip, l.txns)[0].txn.id, byDesc(l, 'SQ *NORTHSIDE').id, '$15 plus a tip came out as $18.40: suggested');
  assert.equal(autoMatch(tip, l.txns), null, 'but not matched without you');
  assert.equal(autoMatch({ total: 999, date: '2026-01-01', vendor: 'Elsewhere' }, l.txns), null);
  const r = l.addReceipt('depot.jpg', Buffer.from('jpeg'), { vendor: 'Office Depot', date: '2027-03-08', total: 4250 });
  assert.equal(r.txnId, depot.id);
  assert.equal(depot.receiptId, r.id);
  assert.throws(() => l.addReceipt('note.txt', Buffer.from('x')), /photos/);
  l.deleteReceipt(r.id);
  assert.equal(depot.receiptId, null);
});

test('the month summary leaves transfers out and counts what still needs you', () => {
  const l = fresh();
  l.addImport('Checking', 'march.csv', importCsv(BANK_CSV));
  for (const [s, c] of [['GUSTO', 'payroll'], ['STRIPE TRANSFER ST-9', 'sales'], ['STRIPE TRANSFER ST-7', 'sales'], ['ADOBE', 'software'], ['OFFICE DEPOT', 'office'], ['SAVINGS', 'transfer']]) l.setCategory(byDesc(l, s).id, c, { sameForPayee: false });
  const s = monthSummary(l.txns, l.categories, '2027-03');
  assert.equal(s.income, 425215);
  assert.equal(s.spending, 420000 + 5999 + 4250);
  assert.equal(s.net, 425215 - 430249);
  assert.equal(s.transfers, -100000);
  assert.equal(s.questions, 2);
  assert.deepEqual(s.receipts, { needed: 1, have: 0, from: 7500 }, 'only the payroll is over $75 and not a transfer');
  assert.equal(s.expenseLines[0].id, 'payroll');
  const csv = transactionsCsv(l.txns, l.categories, {});
  assert.match(csv, /^Date,Account,Description,Amount,Category/);
  assert.match(csv, /2027-03-01,Checking,GUSTO PAYROLL 8812,-4200.00,Payroll,expense,You/);
  assert.match(csv, /Not sorted yet/);
  assert.match(summaryCsv(s), /Left over,-50\.34/);
});

test('a CSV cell a spreadsheet would run as a formula is made harmless', () => {
  const l = fresh();
  l.addImport('Checking', 'x.csv', importCsv('Date,Description,Amount\n03/01/2027,=HYPERLINK("x"),-5\n'));
  assert.match(transactionsCsv(l.txns, l.categories), /,'=HYPERLINK/);
});
