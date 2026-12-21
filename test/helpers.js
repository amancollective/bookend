import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';

export async function start({ env = {}, now, fetch } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bookend-'));
  const clock = { t: now ?? new Date(2027, 2, 10, 15, 0).getTime() };
  const server = createServer({ env, dataDir, log: () => {}, now: () => clock.t, fetch });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  async function api(method, url, body, headers = {}) {
    const res = await globalThis.fetch(base + url, {
      method, redirect: 'manual',
      headers: { 'X-Bookend': '1', ...(body !== undefined ? { 'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : await res.text();
    return { status: res.status, data, headers: res.headers };
  }
  const close = () => new Promise((r) => { server.close(r); server.closeAllConnections(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return { server, base, api, clock, dataDir, close };
}


/**
 * A pretend Claude API. sort(txn) gives { category, confidence, question } for each transaction
 * it's asked about; receipt gives what it "reads" from a receipt.
 */
export function fakeClaude({ sort = () => ({ category: 'office', confidence: 0.9, question: '' }), receipt = { vendor: 'Paper Co', date: '2027-03-02', total: 42.5, currency: 'USD' }, fail } = {}) {
  const calls = [];
  const fetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push({ url, headers: opts.headers, body });
    const reply = (status, b) => ({ ok: status < 400, status, json: async () => b });
    if (fail) return reply(fail.status, { error: { message: fail.message } });
    if (opts.headers['x-api-key'] !== 'sk-ant-test-0123456789abcdef') return reply(401, { error: { message: 'invalid x-api-key' } });
    const content = body.messages[0].content;
    if (Array.isArray(content)) return reply(200, { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(receipt) }] });
    const lines = content.split('\n').filter((l) => /^[a-f0-9]{12} \| /.test(l)).map((l) => { const [id, date, desc, amount] = l.split(' | '); return { id, date, desc, amount: Math.round(Number(amount) * 100) }; });
    return reply(200, { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ answers: lines.map((t) => ({ id: t.id, ...sort(t) })) }) }] });
  };
  return { fetch, calls };
}

export const BANK_CSV = `Account statement,,,,
Business checking ****4821,,,,
Date,Description,Debit,Credit,Balance
03/01/2027,GUSTO PAYROLL 8812,"4,200.00",,10000.00
03/02/2027,SQ *NORTHSIDE COFFEE 0423 SEATTLE WA,18.40,,9981.60
03/03/2027,STRIPE TRANSFER ST-9X2K,,"1,942.15",11923.75
03/05/2027,ADOBE *CREATIVE CLOUD,59.99,,11863.76
03/09/2027,OFFICE DEPOT #1123,42.50,,11821.26
03/12/2027,NORTHSIDE COFFEE #12,6.25,,11815.01
03/15/2027,TRANSFER TO SAVINGS,"1,000.00",,10815.01
03/20/2027,STRIPE TRANSFER ST-7Q1M,,"2,310.00",13125.01
`;
