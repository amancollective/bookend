// Transactions, categories, rules, receipts and settings, kept in the data folder:
// bookend.json for the books, config.json for settings and the AI key, receipts/ for files.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DEFAULT_CATEGORIES, fromRules, payeeKey } from './categorise.js';
import { autoMatch, RECEIPT_TYPES, MAX_RECEIPT } from './receipts.js';

export class InputError extends Error {}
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

export const DEFAULT_SETTINGS = { business: '', currency: 'USD', locale: 'en-US', ai: { provider: 'anthropic', key: '', model: '' }, threshold: 0.8, monthlyAiLimit: 200 };

export class Ledger {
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
