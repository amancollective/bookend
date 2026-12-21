import test from 'node:test';
import assert from 'node:assert/strict';
import { start, fakeClaude, BANK_CSV } from './helpers.js';
import { staticFile } from '../server.mjs';

const KEY = 'sk-ant-test-0123456789abcdef';

test('without a password, only this computer can use it', async () => {
  const s = await start();
  try {
    assert.equal((await s.api('GET', '/api/state')).status, 200);
    assert.equal((await s.api('GET', '/api/state', undefined, { 'X-Forwarded-For': '203.0.113.9' })).status, 401, 'a proxy in front means it is not just this computer');
    assert.equal((await s.api('PUT', '/api/settings', { business: 'x' }, { 'X-Bookend': '' })).status, 403, 'changes need the app header');
  } finally { await s.close(); }
});

test('with a password, you sign in first', async () => {
  const s = await start({ env: { BOOKEND_PASSWORD: 'correct horse' } });
  try {
    assert.equal((await s.api('GET', '/api/state')).status, 401);
    assert.equal((await s.api('POST', '/api/login', { password: 'nope' })).status, 401);
    assert.equal((await s.api('POST', '/api/login', { password: 'correct horse' })).status, 200);
    assert.equal((await s.api('GET', '/api/state')).status, 200);
  } finally { await s.close(); }
});

test('import, sort with the AI, answer a question, and export for the accountant', async () => {
  const claude = fakeClaude({ sort: (t) => (/GUSTO/.test(t.desc) ? { category: 'payroll', confidence: 0.95, question: '' } : /STRIPE/.test(t.desc) ? { category: 'sales', confidence: 0.92, question: '' } : { category: 'meals', confidence: 0.4, question: 'Was this for the business?' }) });
  const s = await start({ env: { BOOKEND_AI_KEY: KEY }, fetch: claude.fetch });
  try {
    const preview = await s.api('POST', '/api/import/preview', { name: 'march.csv', text: BANK_CSV });
    assert.equal(preview.data.preview.total, 8);
    assert.equal(preview.data.txns.length, 0, 'a preview adds nothing');
    const r = await s.api('POST', '/api/import', { name: 'march.csv', text: BANK_CSV, account: 'Checking' });
    assert.equal(r.status, 201);
    assert.equal(r.data.imported.added, 8);
    assert.deepEqual([r.data.sorted.byAi, r.data.sorted.questions], [3, 5]);
    assert.equal(r.data.settings.ai.hasKey, true);
    assert.equal(r.data.settings.ai.keyFromServer, true);
    assert.equal(JSON.stringify(r.data).includes(KEY), false, 'the key never goes to the browser');
    assert.equal(r.data.settings.aiUsed, 1);
    const coffee = r.data.txns.find((t) => t.desc.startsWith('SQ *NORTHSIDE'));
    const a = await s.api('PUT', `/api/txns/${coffee.id}`, { category: 'meals' });
    assert.equal(a.data.alsoSorted, 1);
    const again = await s.api('POST', '/api/import', { name: 'march.csv', text: BANK_CSV, account: 'Checking' });
    assert.equal(again.data.imported.duplicates, 8);
    assert.equal(claude.calls.length, 1, 'nothing new, so no AI request');
    const csv = await s.api('GET', '/api/export/transactions.csv?from=2027-03-01&to=2027-03-31');
    assert.match(csv.headers.get('content-disposition'), /bookend-transactions-2027-03-01-to-2027-03-31\.csv/);
    assert.match(csv.data, /GUSTO PAYROLL 8812,-4200.00,Payroll,expense,AI/);
    const sum = await s.api('GET', '/api/export/summary.csv?month=2027-03');
    assert.match(sum.data, /Total money in,4252.15/);
    assert.equal((await s.api('GET', '/api/export/summary.csv?month=march')).status, 400);
  } finally { await s.close(); }
});

test('a receipt is read by the AI model and matched to its transaction', async () => {
  const claude = fakeClaude({ receipt: { vendor: 'Office Depot', date: '2027-03-08', total: 42.5, currency: 'USD' } });
  const s = await start({ fetch: claude.fetch });
  try {
    await s.api('PUT', '/api/settings', { ai: { provider: 'anthropic', key: KEY } });
    const st = await s.api('GET', '/api/state');
    assert.equal(st.data.settings.ai.hasKey, true);
    assert.equal(JSON.stringify(st.data).includes(KEY), false);
    await s.api('POST', '/api/import', { name: 'march.csv', text: BANK_CSV, account: 'Checking' });
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const up = await s.api('POST', '/api/receipts', png, { 'X-Filename': encodeURIComponent('depot receipt.png') });
    assert.equal(up.status, 201);
    const rec = up.data.receipts.find((x) => x.id === up.data.receipt);
    const depot = up.data.txns.find((t) => t.desc.startsWith('OFFICE DEPOT'));
    assert.equal(rec.total, 4250);
    assert.equal(rec.txnId, depot.id);
    const sent = claude.calls.at(-1).body.messages[0].content[0];
    assert.equal(sent.type, 'image');
    assert.equal(sent.source.media_type, 'image/png');
    const file = await s.api('GET', `/api/receipts/${rec.id}/file`);
    assert.equal(file.headers.get('content-type'), 'image/png');
    assert.match(file.headers.get('content-security-policy'), /sandbox/);
    assert.equal((await s.api('POST', '/api/receipts', Buffer.from('x'), { 'X-Filename': 'evil.html' })).status, 400);
    const un = await s.api('POST', `/api/receipts/${rec.id}/match`, {});
    assert.equal(un.data.txns.find((t) => t.id === depot.id).receiptId, null);
    assert.equal((await s.api('POST', `/api/receipts/${rec.id}/match`, { txnId: depot.id })).data.receipts[0].txnId, depot.id);
  } finally { await s.close(); }
});

test('without an AI key everything new becomes a question, and settings are checked', async () => {
  const s = await start();
  try {
    const r = await s.api('POST', '/api/import', { name: 'march.csv', text: BANK_CSV });
    assert.equal(r.data.sorted.questions, 8);
    assert.equal((await s.api('PUT', '/api/settings', { currency: 'DOLLARS' })).status, 400);
    assert.equal((await s.api('PUT', '/api/settings', { ai: { key: 'not a key' } })).status, 400);
    assert.equal((await s.api('POST', '/api/rules', { match: 'stripe', category: 'sales', direction: 'in' })).data.applied, 2);
    const c = await s.api('POST', '/api/categories', { name: 'Studio rent', kind: 'expense' });
    assert.equal(c.data.id, 'studio-rent');
    assert.equal((await s.api('DELETE', '/api/categories/sales')).status, 400, 'a category in use stays');
    assert.equal((await s.api('POST', '/api/import', { name: 'notes.txt', text: 'hello' })).status, 400);
  } finally { await s.close(); }
});

test('only the site folder is served', () => {
  assert.ok(staticFile('/app/'));
  assert.equal(staticFile('/../server.mjs'), null);
  assert.equal(staticFile('/data/bookend.json'), null);
  assert.equal(staticFile('/app/%2e%2e/%2e%2e/server.mjs'), null);
});
