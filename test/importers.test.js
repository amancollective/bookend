import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMoney, parseDate, importCsv, importOfx, importFile, guessDateOrder } from '../src/importers.js';
import { BANK_CSV } from './helpers.js';

test('reads amounts the way banks write them', () => {
  assert.equal(parseMoney('$1,234.56'), 123456);
  assert.equal(parseMoney('(1,234.56)'), -123456);
  assert.equal(parseMoney('12.50-'), -1250);
  assert.equal(parseMoney('12.00 DR'), -1200);
  assert.equal(parseMoney('1.234,56', { decimalComma: true }), 123456);
  assert.equal(parseMoney(''), null);
});

test('reads dates in the usual forms, and refuses impossible ones', () => {
  for (const s of ['2027-03-14', '20270314', '03/14/2027', '14 Mar 2027', 'Mar 14, 2027']) assert.equal(parseDate(s), '2027-03-14', s);
  assert.equal(parseDate('14/03/2027', 'DMY'), '2027-03-14');
  assert.equal(parseDate('2/30/2027'), null);
  assert.equal(guessDateOrder(['01/02/2027', '25/02/2027']), 'DMY');
});

test('a bank CSV with lines above the header and debit and credit columns', () => {
  const r = importCsv(BANK_CSV);
  assert.equal(r.transactions.length, 8);
  assert.deepEqual(r.transactions[0], { date: '2027-03-01', desc: 'GUSTO PAYROLL 8812', amount: -420000, ref: '' });
  assert.equal(r.transactions[2].amount, 194215);
  assert.equal(r.skipped, 0);
});

test('a one-amount CSV and an OFX file', () => {
  const csv = importFile('x.csv', 'Posted Date,Payee,Amount\n2027-03-02,Rent March,-1800.00\n2027-03-04,Client A,950\n');
  assert.deepEqual(csv.transactions.map((t) => t.amount), [-180000, 95000]);
  const ofx = importOfx('<OFX><BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20270305120000<TRNAMT>-59.99<FITID>A1<NAME>ADOBE</STMTTRN></BANKTRANLIST></OFX>');
  assert.deepEqual(ofx.transactions, [{ date: '2027-03-05', desc: 'ADOBE', amount: -5999, ref: 'A1' }]);
  assert.throws(() => importFile('x.csv', 'hello\nworld\n'), /date and amount|no transactions/);
});
