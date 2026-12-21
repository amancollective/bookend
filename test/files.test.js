import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserEngine } from '../scripts/build-engine.mjs';
import { BANK_CSV } from './helpers.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('the browser copy of the code is up to date (run "npm run build" if this fails)', () => {
  assert.equal(fs.readFileSync(path.join(root, 'site/shared/engine.js'), 'utf8'), browserEngine());
});

test('the browser copy imports, sorts and summarises like the server', async () => {
  const window = {};
  new Function('window', 'crypto', 'btoa', fs.readFileSync(path.join(root, 'site/shared/engine.js'), 'utf8'))(window, globalThis.crypto, globalThis.btoa);
  const E = window.BookendEngine;
  const ledger = new E.Ledger('demo');
  const r = E.handle(ledger, 'POST', '/api/import', { name: 'march.csv', text: BANK_CSV, account: 'Checking' });
  assert.equal(r.data.imported.added, 8);
  assert.equal(E.handle(ledger, 'POST', '/api/import', { name: 'march.csv', text: BANK_CSV, account: 'Checking' }).data.imported.duplicates, 8, 'the quick hash still spots a second import');
  E.handle(ledger, 'POST', '/api/rules', { match: 'stripe transfer', category: 'sales', direction: 'in' });
  const sorted = await E.sortNew(ledger, null);
  assert.equal(sorted.questions, 6);
  const s = E.monthSummary(ledger.txns, ledger.categories, '2027-03');
  assert.equal(s.income, 425215);
  assert.equal(E.handle(ledger, 'GET', '/api/nothing', {}), null);
});

test('the app builds its pages without inserting HTML from data', () => {
  const js = fs.readFileSync(path.join(root, 'site/app/app.js'), 'utf8');
  assert.ok(!/innerHTML|insertAdjacentHTML|document\.write/.test(js));
});

test('the sample bank file imports cleanly', async () => {
  const { importFile } = await import('../src/importers.js');
  const r = importFile('sample-bank.csv', fs.readFileSync(path.join(root, 'site/samples/sample-bank.csv'), 'utf8'));
  assert.equal(r.transactions.length, 16);
  assert.equal(r.skipped, 0);
});
