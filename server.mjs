// Runs Bookend.
//   /app/          the app: transactions, questions, receipts, monthly summary, rules and settings
// Settings:
//   PORT, HOST              where to listen (default 127.0.0.1:8080; set HOST=0.0.0.0 on a server)
//   BOOKEND_PASSWORD        your password (needed when not on your own computer)
//   BOOKEND_AI_KEY          your Claude or OpenAI API key (or enter it in Settings)
//   BOOKEND_AI_PROVIDER     anthropic (default) or openai
//   BOOKEND_AI_MODEL        a model name, if you want a different one from the default
//   BOOKEND_DATA_DIR        where everything is kept (default ./data)
//   BOOKEND_TRUST_PROXY     set to 1 behind a proxy such as Render's
//   BOOKEND_SECRET          signs sign-in cookies (made and kept in the data folder if not set)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Ledger, InputError } from './src/ledger.js';
import { MAX_RECEIPT, readReceipt } from './src/receipts.js';
import { AiError } from './src/categorise.js';
import { sortNew } from './src/sorting.js';
import { monthSummary, transactionsCsv, summaryCsv } from './src/summary.js';
import { appState, handle } from './src/api.js';
import { sameText, loadSecret, sessions, readCookie, sessionCookie, limiter, COOKIE } from './src/auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(here, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json; charset=utf-8', '.csv': 'text/csv; charset=utf-8' };
const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-src 'self' blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const LOOPBACK = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

export function staticFile(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || !['app', 'shared', 'fonts', 'logo.svg', 'favicon.svg', 'index.html', 'docs.css', 'example.png', 'samples'].includes(parts[0])) return null;
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  const file = path.join(SITE, ...parts);
  return file.startsWith(SITE + path.sep) ? file : null;
}

const download = (name) => `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}`;

export function createServer({ env = process.env, dataDir, log = console.log, now = () => Date.now(), fetch: doFetch = fetch } = {}) {
  const dir = dataDir ?? env.BOOKEND_DATA_DIR ?? path.join(here, 'data');
  const ledger = new Ledger(dir, { now });
  const password = env.BOOKEND_PASSWORD || '';
  const trustProxy = env.BOOKEND_TRUST_PROXY === '1';
  const auth = sessions(loadSecret(env, dir), { now });
  const version = crypto.createHash('sha256').update(password).digest('hex').slice(0, 12);
  const loginLimit = limiter({ max: 10, windowMs: 15 * 60e3, now });
  const ai = () => {
    const s = ledger.settings.ai;
    const key = env.BOOKEND_AI_KEY || s.key;
    if (!key) return null;
    return { provider: env.BOOKEND_AI_PROVIDER || s.provider, model: env.BOOKEND_AI_MODEL || s.model, key, fetch: doFetch, apiBase: env.BOOKEND_AI_BASE || undefined };
  };
  const today = () => { const d = new Date(now()); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  let busy = Promise.resolve(); // one AI run at a time, so two clicks don't sort the same transactions twice
  const queue = (fn) => { const p = busy.then(fn, fn); busy = p.catch(() => {}); return p; };

  const send = (res, status, data, extra = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(JSON.stringify(data));
  };
  const redirect = (res, to) => { res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' }); res.end(); };
  const remoteOf = (req) => (trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress);
  const signedIn = (req) => {
    const s = auth.read(readCookie(req.headers.cookie, COOKIE));
    if (s?.who === 'owner' && password && s.version === version) return true;
    return !password && LOOPBACK(remoteOf(req)) && !(req.headers['x-forwarded-for'] && !trustProxy);
  };
  async function readBody(req, max = 5e6) {
    const chunks = [];
    let total = 0;
    for await (const c of req) { total += c.length; if (total > max) throw new InputError(max >= MAX_RECEIPT ? 'Receipts can be up to 10 MB.' : 'That file is too big. Bank files can be up to 5 MB.'); chunks.push(c); }
    return Buffer.concat(chunks);
  }
  async function readJson(req) {
    const b = await readBody(req);
    try { return JSON.parse(b.toString('utf8') || '{}'); } catch { throw new InputError("The request isn't valid JSON."); }
  }
  const state = () => appState(ledger, today(), { aiKey: env.BOOKEND_AI_KEY || undefined, aiKeyFromServer: Boolean(env.BOOKEND_AI_KEY), aiProviderFromServer: env.BOOKEND_AI_PROVIDER || undefined, passwordSet: Boolean(password) });

  async function routes(req, res, url) {
    const method = req.method;
    const route = url.pathname.replace(/\/+$/, '');
    let m;
    if (route === '/api/login' && method === 'POST') {
      if (req.headers['x-bookend'] !== '1') return send(res, 403, { error: 'Sign in from the app.' });
      if (!loginLimit.take(remoteOf(req))) return send(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
      const b = await readJson(req);
      if (!password || !sameText(String(b.password ?? ''), password)) return send(res, 401, { error: password ? 'That password isn\'t right.' : 'Set BOOKEND_PASSWORD to sign in from another computer.' });
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.make('owner', version), { secure: trustProxy || req.socket.encrypted, days: 30 }) });
    }
    if (route === '/api/logout' && method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', {}) });
    if (!signedIn(req)) return send(res, 401, { error: 'Please sign in.', passwordSet: Boolean(password) });
    if (method !== 'GET' && req.headers['x-bookend'] !== '1') return send(res, 403, { error: 'Changes must come from the app.' });

    if (route === '/api/state' && method === 'GET') return send(res, 200, state());

    if (route === '/api/import' && method === 'POST') {
      const r = handle(ledger, method, route, await readJson(req));
      const sorted = await queue(() => sortNew(ledger, ai()));
      return send(res, 201, { ...state(), imported: r.data.imported, sorted });
    }
    if (route === '/api/sort' && method === 'POST') {
      const sorted = await queue(() => sortNew(ledger, ai()));
      return send(res, 200, { ...state(), sorted });
    }

    if (route === '/api/receipts' && method === 'POST') {
      let name;
      try { name = decodeURIComponent(String(req.headers['x-filename'] ?? '')); } catch { throw new InputError('That file name can\'t be read.'); }
      const type = Ledger.receiptType(name);
      const data = await readBody(req, MAX_RECEIPT);
      let read = {}, aiError = '';
      const a = ai();
      if (a && data.length && ledger.aiAllowance(1)) {
        try { read = await readReceipt(a, { data, type, name }); ledger.countAi(1); } catch (e) { if (!(e instanceof AiError)) throw e; aiError = e.message; }
      }
      const r = ledger.addReceipt(name, data, read);
      return send(res, 201, { ...state(), receipt: r.id, aiError });
    }
    if ((m = route.match(/^\/api\/receipts\/([a-f0-9]{24})\/file$/)) && method === 'GET') {
      const r = ledger.receipt(m[1]);
      res.writeHead(200, { 'Content-Type': r.type, 'Content-Length': r.size, 'Content-Disposition': `${url.searchParams.get('view') ? 'inline' : 'attachment'}; ${download(r.name).split('; ').slice(1).join('; ')}`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; object-src 'self'" });
      return fs.createReadStream(ledger.receiptFile(m[1])).pipe(res);
    }
    if ((m = route.match(/^\/api\/receipts\/([a-f0-9]{24})\/read$/)) && method === 'POST') {
      const r = ledger.receipt(m[1]);
      const a = ai();
      if (!a) throw new InputError('Add an AI key in Settings to read receipts for you, or type the total yourself.');
      if (!ledger.aiAllowance(1)) throw new InputError('You\'ve used this month\'s AI requests. You can raise the limit in Settings.');
      let read;
      try { read = await readReceipt(a, { data: fs.readFileSync(ledger.receiptFile(r.id)), type: r.type, name: r.name }); } catch (e) { if (e instanceof AiError) throw new InputError(e.message); throw e; }
      ledger.countAi(1);
      Object.assign(r, { vendor: read.vendor || r.vendor, date: read.date ?? r.date, total: read.total ?? r.total, readBy: 'ai' });
      if (!r.txnId) ledger.tryMatch(r);
      ledger.save();
      return send(res, 200, state());
    }

    if (route === '/api/export/transactions.csv' && method === 'GET') {
      const from = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('from') ?? '') ? url.searchParams.get('from') : undefined;
      const to = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('to') ?? '') ? url.searchParams.get('to') : undefined;
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': download(`bookend-transactions${from ? `-${from}` : ''}${to ? `-to-${to}` : ''}.csv`), 'Cache-Control': 'no-store' });
      return res.end(`\ufeff${transactionsCsv(ledger.txns, ledger.categories, { from, to, receipts: ledger.receipts })}`);
    }
    if (route === '/api/export/summary.csv' && method === 'GET') {
      const month = url.searchParams.get('month') ?? '';
      if (!/^\d{4}-\d{2}$/.test(month)) throw new InputError('Choose a month.');
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': download(`bookend-summary-${month}.csv`), 'Cache-Control': 'no-store' });
      return res.end(`\ufeff${summaryCsv(monthSummary(ledger.txns, ledger.categories, month))}`);
    }

    const r = handle(ledger, method, route, method === 'GET' || method === 'DELETE' ? {} : await readJson(req));
    if (r) return send(res, r.status, { ...state(), ...r.data });
    return send(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/health') return send(res, 200, { ok: true });
      if (url.pathname.startsWith('/api/')) return await routes(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
      if (url.pathname === '/' || url.pathname === '/app') return redirect(res, '/app/');
      const file = staticFile(url.pathname);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found.'); }
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const status = e instanceof InputError ? 400 : 500;
      if (status === 500) log(e);
      if (res.headersSent) return res.end();
      send(res, status, { error: status === 500 ? 'Something went wrong.' : e.message });
    }
  });
  Object.assign(server, { ledger, password });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  let server;
  try { server = createServer(); } catch (e) { console.error(e.message); process.exit(1); }
  server.listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log(`Bookend is running at http://localhost:${port}/app/`);
    if (!server.password) console.log('  No BOOKEND_PASSWORD set, so it only works from this computer.');
  });
  process.on('SIGTERM', () => process.exit(0));
  process.on('SIGINT', () => process.exit(0));
}
