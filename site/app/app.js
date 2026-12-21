/* Bookend's app: this month's summary, questions, transactions, receipts, importing, categories,
   rules and settings. On GitHub Pages (or with #demo) it runs a demo: the same code as the server,
   on a pretend disk in this browser tab, with a made-up bakery. Nothing is sent anywhere. */
(function () {
  'use strict';
  var E = window.BookendEngine;
  if (location.hash.indexOf('#demo') === 0) { try { sessionStorage.setItem('bookend-demo', '1'); } catch (e) { /* private mode */ } history.replaceState(null, '', location.pathname + '#/overview'); }
  var DEMO = location.hostname.endsWith('github.io') || location.protocol === 'file:' || (function () { try { return sessionStorage.getItem('bookend-demo') === '1'; } catch (e) { return false; } })();
  var S = null;
  var route = { view: 'overview', arg: null };
  var ui = { month: null, filter: 'all', search: '', txMonth: 'all', pending: null, chosen: {} };
  var $ = function (id) { return document.getElementById(id); };

  /* ------------------------------------------------------------ small helpers */
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'text') n.textContent = v;
      else if (k === 'class') n.className = v;
      else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
      else if (k === 'value') n.value = v;
      else if (k === 'checked' || k === 'disabled' || k === 'selected') n[k] = Boolean(v);
      else n.setAttribute(k, v === true ? '' : v);
    });
    (kids || []).forEach(function (c) { if (c !== null && c !== undefined && c !== false) n.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c); });
    return n;
  }
  function toast(text) {
    var t = $('toast');
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { t.hidden = true; }, 4200);
  }
  function money(cents, opts) {
    try { return new Intl.NumberFormat(S.settings.locale, Object.assign({ style: 'currency', currency: S.settings.currency }, opts || {})).format(cents / 100); } catch (e) { return (cents / 100).toFixed(2); }
  }
  function amountCell(cents) { return el('span', { class: 'num' + (cents > 0 ? ' in' : ''), text: (cents > 0 ? '+' : '') + money(cents) }); }
  function niceDate(iso) { try { return new Intl.DateTimeFormat(S.settings.locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(iso + 'T00:00:00Z')); } catch (e) { return iso; } }
  function monthName(ym, short) { try { return new Intl.DateTimeFormat(S.settings.locale, { month: short ? 'short' : 'long', year: short ? undefined : 'numeric', timeZone: 'UTC' }).format(new Date(ym + '-01T00:00:00Z')); } catch (e) { return ym; } }
  var plural = function (n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); };
  var cat = function (id) { return S.categories.filter(function (c) { return c.id === id; })[0] || null; };
  var txn = function (id) { return S.txns.filter(function (t) { return t.id === id; })[0] || null; };
  var receipt = function (id) { return S.receipts.filter(function (r) { return r.id === id; })[0] || null; };
  var KIND = { income: 'Money in', expense: 'Money out', transfer: 'Not counted', personal: 'Not counted' };
  function head(title, acts) { return el('div', { class: 'head' }, [el('h1', { text: title }), el('div', { class: 'acts' }, acts || [])]); }
  function field(label, input, hint) { return el('label', {}, [label, hint ? el('span', { class: 'hint', text: hint }) : null, input]); }
  function catSelect(value, onchange, blank) {
    var groups = {};
    S.categories.forEach(function (c) { var k = KIND[c.kind]; (groups[k] = groups[k] || []).push(c); });
    return el('select', { onchange: onchange, 'aria-label': 'Category' }, [blank ? el('option', { value: '', text: blank }) : null].concat(Object.keys(groups).map(function (g) {
      return el('optgroup', { label: g }, groups[g].map(function (c) { return el('option', { value: c.id, text: c.name, selected: c.id === value }); }));
    })));
  }
  function saveFile(name, text) {
    var url = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' }));
    var a = el('a', { href: url, download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }
  function download(kind, query, name) {
    if (!DEMO) { var a = el('a', { href: '/api/export/' + kind + '.csv?' + query }); document.body.appendChild(a); a.click(); a.remove(); return; }
    var q = new URLSearchParams(query);
    if (kind === 'summary') saveFile(name, E.summaryCsv(E.monthSummary(D.txns, D.categories, q.get('month'))));
    else saveFile(name, E.transactionsCsv(D.txns, D.categories, { from: q.get('from') || undefined, to: q.get('to') || undefined, receipts: D.receipts }));
  }
  function receiptUrl(r) {
    if (!DEMO) return '/api/receipts/' + r.id + '/file?view=1';
    var data = E.disk.get('demo/receipts/' + r.id);
    return data ? URL.createObjectURL(new Blob([data], { type: r.type })) : null;
  }
  function sortedReport(s) {
    if (!s) return '';
    var parts = [];
    if (s.fromYourData) parts.push(plural(s.fromYourData, 'transaction') + ' sorted from your rules and past answers');
    if (s.byAi) parts.push(s.byAi + ' sorted by AI');
    if (s.questions) parts.push(plural(s.questions, 'question') + ' for you');
    return (parts.length ? parts.join(', ') + '.' : '') + (s.error ? ' ' + s.error : '');
  }

  /* ------------------------------------------------------------ talking to the server, or the demo */
  async function api(method, path, body, headers) {
    if (DEMO) return demo(method, path, body, headers);
    var raw = body instanceof Blob;
    var res = await fetch(path, { method: method, credentials: 'same-origin', headers: Object.assign({ 'X-Bookend': '1' }, body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}, headers || {}), body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
    var data = {};
    try { data = await res.json(); } catch (e) { /* not JSON */ }
    if (res.status === 401) { showLogin(data.passwordSet); throw new Error(data.error || 'Please sign in.'); }
    if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.');
    if (data.txns) S = data;
    return data;
  }
  async function act(method, path, body, done) {
    try { var r = await api(method, path, body); if (done) toast(typeof done === 'function' ? done(r) : done); render(); return r; } catch (e) { toast(e.message); return null; }
  }

  /* ------------------------------------------------------------ the demo */
  var D = null;
  function todayIso() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function demoState() { return JSON.parse(JSON.stringify(E.appState(D, todayIso(), { passwordSet: true, demo: true }))); }
  async function demo(method, path, body, headers) {
    var route = path.split('?')[0];
    var data = {};
    try {
      if (route === '/api/state') { /* nothing to change */ }
      else if (route === '/api/import' && method === 'POST') {
        data.imported = E.handle(D, method, route, body).data.imported;
        data.sorted = await E.sortNew(D, null);
      } else if (route === '/api/sort') data.sorted = await E.sortNew(D, null);
      else if (route === '/api/receipts' && method === 'POST') {
        var bytes = new Uint8Array(await body.arrayBuffer());
        data.receipt = D.addReceipt(decodeURIComponent(headers['X-Filename']), bytes).id;
        data.aiError = 'In the demo, receipts aren\'t sent to an AI. Type the total and Bookend looks for the transaction.';
      } else if (/\/read$/.test(route)) throw new Error('In the demo, receipts aren\'t sent to an AI. Type the total yourself.');
      else {
        var r = E.handle(D, method, route, body);
        if (!r) throw new Error('Not found.');
        data = r.data;
      }
    } catch (e) { throw new Error(e.message); }
    S = Object.assign(demoState(), data);
    return S;
  }
  function demoReceiptImage(lines) {
    try {
      var c = document.createElement('canvas'); c.width = 300; c.height = 380;
      var g = c.getContext('2d');
      g.fillStyle = '#fffdf7'; g.fillRect(0, 0, 300, 380);
      g.fillStyle = '#222'; g.font = 'bold 20px monospace'; g.fillText(lines[0], 24, 46);
      g.font = '15px monospace';
      lines.slice(1).forEach(function (l, i) { g.fillText(l, 24, 92 + i * 28); });
      g.fillText('Made up for the Bookend demo', 24, 352);
      var b64 = c.toDataURL('image/png').split(',')[1];
      var bin = atob(b64), out = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    } catch (e) { return new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]); }
  }
  function demoSeed() {
    D = new E.Ledger('demo');
    var h = function (m, p, b) { return E.handle(D, m, p, b).data; };
    h('PUT', '/api/settings', { business: 'A neighbourhood bakery and café with 6 staff. Sells at the counter, wholesale to two cafés, and online.', currency: 'USD', locale: 'en-US' });
    var now = new Date();
    var month = function (back) { var d = new Date(Date.UTC(now.getFullYear(), now.getMonth() - back, 1)); return [d.getUTCFullYear(), d.getUTCMonth() + 1]; };
    var date = function (back, day) { var m = month(back); var last = new Date(Date.UTC(m[0], m[1], 0)).getUTCDate(); var dd = Math.min(day, last); var iso = m[0] + '-' + String(m[1]).padStart(2, '0') + '-' + String(dd).padStart(2, '0'); return iso > todayIso() ? null : iso; };
    var rows = [];
    var add = function (back, day, desc, amount) { var d = date(back, day); if (d) rows.push([d, desc, amount]); };
    [2, 1, 0].forEach(function (b) {
      var k = 3 - b;
      add(b, 1, 'SUNNYSIDE PROPERTIES RENT', -3200);
      add(b, 2, 'SQUARE DEPOSIT 0' + (412 + k), 5841.2 + k * 212);
      add(b, 3, 'GREENLEAF FLOUR CO INV ' + (2201 + k), -1188.4 - k * 41);
      add(b, 5, 'GUSTO PAYROLL ' + (8800 + k), -6420);
      add(b, 7, 'CITY POWER & GAS', -612.33 + k * 18);
      add(b, 9, 'SQUARE DEPOSIT 0' + (420 + k), 6233.75 - k * 140);
      add(b, 10, 'SHOPIFY PAYOUT ' + (3100 + k), 842.6 + k * 60);
      add(b, 11, 'DAIRY BROS WHOLESALE', -734.1 - k * 22);
      add(b, 12, 'COMCAST BUSINESS', -129.99);
      add(b, 14, 'HARBOR CAFE ACH PMT', 1480);
      add(b, 15, 'SHOPIFY *SUBSCRIPTION', -39);
      add(b, 16, 'SQUARE DEPOSIT 0' + (430 + k), 5977.1 + k * 90);
      add(b, 18, 'GREENLEAF FLOUR CO INV ' + (2301 + k), -1206.9);
      add(b, 19, 'GUSTO PAYROLL ' + (8900 + k), -6420);
      add(b, 20, 'INSTAGRAM ADS META', -150);
      add(b, 22, 'TRANSFER TO SAVINGS 4471', -2000);
      add(b, 24, 'SQUARE DEPOSIT 0' + (440 + k), 6104.45);
      add(b, 26, 'BOX & TWINE PACKAGING', -318.75 - k * 12);
    });
    add(2, 8, 'AMAZON MKTPLACE PMTS', -86.42);
    add(1, 6, 'HOME DEPOT #4410', -212.18);
    add(1, 23, 'BELLA NAPOLI RESTAURANT', -96.5);
    add(0, 4, 'AMAZON MKTPLACE PMTS', -54.99);
    add(0, 8, 'VENMO PAYMENT 1022', -300);
    add(0, 13, 'RESTAURANT DEPOT 0221', -486.2);
    add(0, 17, 'NORTHSIDE ESPRESSO REPAIR', -265);
    var csv = 'Date,Description,Amount\n' + rows.map(function (r) { return r[0] + ',' + r[1] + ',' + r[2].toFixed(2); }).join('\n') + '\n';
    E.handle(D, 'POST', '/api/import', { name: 'checking-statement.csv', text: csv, account: 'Business checking' });
    // What the owner set up and sorted before: a few rules and past choices.
    h('POST', '/api/rules', { match: 'square deposit', category: 'sales', direction: 'in' });
    h('POST', '/api/rules', { match: 'shopify payout', category: 'sales', direction: 'in' });
    h('POST', '/api/rules', { match: 'gusto payroll', category: 'payroll', direction: 'out' });
    h('POST', '/api/rules', { match: 'transfer to savings', category: 'transfer' });
    h('POST', '/api/categories', { name: 'Ingredients', kind: 'expense' });
    var mine = { 'SUNNYSIDE': 'rent', 'GREENLEAF': 'ingredients', 'DAIRY BROS': 'ingredients', 'CITY POWER': 'utilities', 'COMCAST': 'utilities', 'HARBOR CAFE': 'sales', 'INSTAGRAM': 'marketing', 'BOX & TWINE': 'cost-of-goods' };
    var oldest = D.txns.slice().sort(function (a, b) { return a.date.localeCompare(b.date); });
    Object.keys(mine).forEach(function (k) { var t = oldest.filter(function (x) { return x.desc.indexOf(k) === 0 && x.status === 'new'; })[0]; if (t) D.setCategory(t.id, mine[k]); });
    D.sortKnown();
    // Pretend answers from the AI model for new payees, as a server with a key would get them.
    var pretend = { 'SHOPIFY *SUBSCRIPTION': ['software', 0.93, ''], 'AMAZON MKTPLACE': ['office', 0.62, 'Amazon sells almost anything. Was this supplies for the bakery?'], 'HOME DEPOT': ['equipment', 0.58, 'Was this for the bakery or for home?'], 'BELLA NAPOLI': ['meals', 0.51, 'Was this a business meal? Who was it with?'], 'VENMO': ['professional', 0.2, 'Who was this $300 Venmo payment to, and what for?'], 'RESTAURANT DEPOT': ['ingredients', 0.88, ''], 'NORTHSIDE ESPRESSO': ['equipment', 0.86, ''] };
    D.applyAi(D.txns.filter(function (t) { return t.status === 'new'; }).map(function (t) {
      var k = Object.keys(pretend).filter(function (p) { return t.desc.indexOf(p) === 0; })[0];
      return k ? { id: t.id, category: pretend[k][0], confidence: pretend[k][1], question: pretend[k][2] } : null;
    }).filter(Boolean));
    D.askRest();
    D.txns.filter(function (t) { return t.status === 'sorted' && t.settledBy === 'ai' && t.date < date(0, 1); }).forEach(function (t) { t.settledBy = 'you'; });
    // Receipts: two matched by amount and date, one waiting for a total.
    var depot = D.txns.filter(function (t) { return t.desc.indexOf('RESTAURANT DEPOT') === 0; })[0];
    if (depot) D.addReceipt('restaurant-depot.png', demoReceiptImage(['RESTAURANT DEPOT', 'Butter 36 lb      214.20', 'Eggs 15 dz         96.00', 'Cream 6 gal       176.00', '', 'TOTAL            486.20', depot.date]), { vendor: 'Restaurant Depot', date: depot.date, total: 48620 });
    var repair = D.txns.filter(function (t) { return t.desc.indexOf('NORTHSIDE ESPRESSO') === 0; })[0];
    if (repair) D.addReceipt('espresso-repair.png', demoReceiptImage(['NORTHSIDE ESPRESSO', 'Group head service 180.00', 'Gaskets            45.00', 'Call-out           40.00', '', 'TOTAL            265.00', repair.date]), { vendor: 'Northside Espresso Repair', date: repair.date, total: 26500 });
    D.addReceipt('photo-from-phone.png', demoReceiptImage(['BELLA NAPOLI', '2 x lunch          68.00', 'Drinks             12.00', 'Tip               16.50', '', 'TOTAL             96.50']), {});
    D.receipts.forEach(function (r) { r.readBy = r.total ? 'ai' : null; });
    D.save();
  }

  /* ------------------------------------------------------------ sign-in */
  function showLogin(passwordSet) {
    $('shell').hidden = true;
    $('login').hidden = false;
    $('login-error').textContent = passwordSet === false ? 'Bookend only opens from the computer it runs on until you set BOOKEND_PASSWORD.' : '';
    $('login-password').focus();
  }
  $('login-form').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    try {
      var res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Bookend': '1' }, body: JSON.stringify({ password: $('login-password').value }) });
      var d = await res.json();
      if (!res.ok) { $('login-error').textContent = d.error; return; }
      $('login-password').value = '';
      await boot();
    } catch (e) { $('login-error').textContent = 'Bookend can\'t be reached. Is it running?'; }
  });

  /* ------------------------------------------------------------ views */
  function viewOverview() {
    var main = [];
    if (!S.months.length) {
      return [head('This month'), el('div', { class: 'card empty' }, [el('h2', { text: 'Start with a bank file' }), el('p', { text: 'Download your business account\'s transactions from your bank\'s website as a CSV, OFX or QFX file, and import it. Bookend sorts what it can and asks you about the rest.' }), el('a', { class: 'btn primary', href: '#/import', text: 'Import a bank file' })])];
    }
    var m = ui.month && S.summaries[ui.month] ? ui.month : S.months[0];
    var s = S.summaries[m];
    var pick = el('select', { 'aria-label': 'Month', onchange: function () { ui.month = this.value; render(); } }, S.months.slice(0, 24).map(function (x) { return el('option', { value: x, text: monthName(x), selected: x === m }); }));
    var last = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();
    main.push(head(monthName(m), [pick,
      el('button', { class: 'btn', type: 'button', text: 'Summary (CSV)', onclick: function () { download('summary', 'month=' + m, 'bookend-summary-' + m + '.csv'); } }),
      el('button', { class: 'btn', type: 'button', text: 'Transactions (CSV)', onclick: function () { download('transactions', 'from=' + m + '-01&to=' + m + '-' + last, 'bookend-transactions-' + m + '.csv'); } }),
      el('button', { class: 'btn', type: 'button', text: 'Print', onclick: function () { window.print(); } })]));
    var open = S.txns.filter(function (t) { return t.status !== 'sorted'; }).length;
    if (open) main.push(el('div', { class: 'notice warn' }, [el('span', { text: plural(open, 'transaction') + ' need' + (open === 1 ? 's' : '') + ' you. ' + (s.questions ? s.questions + ' of them are in ' + monthName(m, true) + ', so these totals can still change.' : '') }), el('a', { class: 'btn small', href: '#/questions', text: 'Answer them' })]));
    else main.push(el('div', { class: 'notice good' }, [el('span', { text: 'Every transaction is sorted.' + (s.byAi ? ' ' + s.byAi + (s.byAi === 1 ? ' was' : ' were') + ' sorted by AI this month; you can check them in Transactions.' : '') })]));
    main.push(el('div', { class: 'grid' }, [
      el('div', { class: 'card stat' }, [el('div', { class: 'mute', text: 'Money in' }), el('div', { class: 'big', text: money(s.income) }), el('div', { class: 'hint', text: 'Sales and other income' })]),
      el('div', { class: 'card stat' }, [el('div', { class: 'mute', text: 'Money out' }), el('div', { class: 'big', text: money(s.spending) }), el('div', { class: 'hint', text: 'Costs of running the business' })]),
      el('div', { class: 'card stat ' + (s.net >= 0 ? 'good' : 'warn') }, [el('div', { class: 'mute', text: 'Left over' }), el('div', { class: 'big', text: money(s.net) }), el('div', { class: 'hint', text: 'Before tax. Transfers and personal spending aren\'t counted.' })]),
      el('div', { class: 'card stat' }, [el('div', { class: 'mute', text: 'Receipts' }), el('div', { class: 'big', text: s.receipts.needed ? s.receipts.have + ' of ' + s.receipts.needed : 'None needed' }), s.receipts.needed ? el('div', { class: 'meter', role: 'img', 'aria-label': Math.round(s.receipts.have / s.receipts.needed * 100) + '% have a receipt' }, [(function () { var x = el('span'); x.style.width = (s.receipts.have / s.receipts.needed * 100) + '%'; return x; })()]) : null, el('div', { class: 'hint', text: 'Spends of ' + money(s.receipts.from, { maximumFractionDigits: 0 }) + ' or more with a receipt' })]),
    ]));
    var max = Math.max.apply(null, S.trend.map(function (t) { return Math.max(t.income, t.spending); }).concat([1]));
    main.push(el('div', { class: 'card' }, [el('h2', { text: 'The last six months' }),
      el('div', { class: 'bars', role: 'img', 'aria-label': S.trend.map(function (t) { return monthName(t.month, true) + ': ' + money(t.income) + ' in, ' + money(t.spending) + ' out'; }).join('; ') }, S.trend.map(function (t) {
        var bi = el('span', { class: 'i' }), bo = el('span', { class: 'o' });
        bi.style.height = (t.income / max * 100) + '%'; bo.style.height = (t.spending / max * 100) + '%';
        return el('div', { class: 'm' }, [el('div', { class: 'pair' }, [bi, bo]), el('div', { class: 'lbl', text: monthName(t.month, true) })]);
      })),
      el('div', { class: 'legend' }, [el('span', {}, [(function () { var i = el('i'); i.style.background = 'var(--mint)'; return i; })(), 'Money in']), el('span', {}, [(function () { var i = el('i'); i.style.background = 'var(--acc)'; return i; })(), 'Money out'])])]));
    function lines(title, list, total, sign) {
      return el('div', { class: 'card' }, [el('h2', { text: title }), list.length ? el('table', { class: 'lines' }, [el('tbody', {}, list.map(function (l) {
        return el('tr', {}, [el('td', {}, [el('a', { href: '#/transactions', onclick: function () { ui.txMonth = m; ui.filter = 'cat:' + l.id; ui.search = ''; }, text: l.name })]), el('td', { class: 'r mute', text: plural(l.count, 'item') }), el('td', { class: 'r num', text: money(sign * l.total) })]);
      }).concat([el('tr', {}, [el('td', {}, [el('b', { text: 'Total' })]), el('td'), el('td', { class: 'r num' }, [el('b', { text: money(total) })])])]))]) : el('p', { class: 'mute', text: 'Nothing yet.' })]);
    }
    main.push(el('div', { class: 'two' }, [lines('Money in', s.incomeLines, s.income, 1), lines('Money out', s.expenseLines, s.spending, -1)]));
    if (s.transfers || s.personal) main.push(el('p', { class: 'mute', text: 'Not counted above: ' + [s.transfers ? money(s.transfers) + ' in transfers between your accounts' : '', s.personal ? money(s.personal) + ' of personal spending' : ''].filter(Boolean).join(' and ') + '.' }));
    return main;
  }

  function viewQuestions() {
    var list = S.txns.filter(function (t) { return t.status !== 'sorted'; });
    var out = [head('Questions', [list.length ? el('span', { class: 'mute', text: plural(list.length, 'transaction') + ' waiting' }) : null])];
    if (!list.length) return out.concat([el('div', { class: 'card empty' }, [el('h2', { text: 'Nothing to answer' }), el('p', { text: 'Bookend asks here when it can\'t tell what a transaction is. When you import your next bank file, anything new shows up here.' })])]);
    out.push(el('p', { class: 'mute', text: 'Your answer for a payee is used for every open question about the same payee, and for that payee from now on.' }));
    list.forEach(function (t) {
      var chosen = ui.chosen[t.id] || t.suggestion || '';
      var note = el('input', { type: 'text', placeholder: 'A note for your accountant (optional)', value: t.note || '', 'aria-label': 'Note' });
      var sel = catSelect(chosen, function () { ui.chosen[t.id] = this.value; }, 'Choose a category');
      var suggested = t.suggestion && cat(t.suggestion);
      var common = ['personal', 'meals', 'office', 'equipment'].filter(function (id) { return cat(id) && id !== t.suggestion; }).slice(0, 3);
      out.push(el('div', { class: 'card q' }, [
        el('div', { class: 'top' }, [el('div', {}, [el('div', { class: 'desc', text: t.desc }), el('span', { class: 'sub', text: niceDate(t.date) + ' · ' + t.account })]), el('div', { class: 'r' }, [amountCell(t.amount)])]),
        el('div', { class: 'ask', text: t.question || (suggested ? 'Is this ' + suggested.name + '?' : 'Which category is this?') }),
        el('div', { class: 'chips' }, (suggested ? [el('button', { class: 'chip pick', type: 'button', text: 'Yes, ' + suggested.name, onclick: function () { answer(t, t.suggestion, note.value); } })] : []).concat(common.map(function (id) { return el('button', { class: 'chip', type: 'button', text: cat(id).name, onclick: function () { answer(t, id, note.value); } }); }))),
        el('div', { class: 'row' }, [el('label', {}, ['Or choose', sel]), el('label', {}, ['Note', note]), el('button', { class: 'btn primary', type: 'button', text: 'Save', onclick: function () { if (!sel.value) { toast('Choose a category first.'); return; } answer(t, sel.value, note.value); } })]),
      ]));
    });
    return out;
  }
  function answer(t, category, note) {
    act('PUT', '/api/txns/' + t.id, { category: category, note: note }, function (r) { delete ui.chosen[t.id]; return 'Saved as ' + cat(category).name + '.' + (r.alsoSorted ? ' ' + plural(r.alsoSorted, 'more from this payee was', 'more from this payee were') + ' sorted the same way.' : ''); });
  }

  function viewTransactions() {
    var months = ['all'].concat(S.months);
    var list = S.txns.filter(function (t) {
      if (ui.txMonth !== 'all' && t.date.slice(0, 7) !== ui.txMonth) return false;
      if (ui.filter === 'questions' && t.status === 'sorted') return false;
      if (ui.filter === 'ai' && !(t.status === 'sorted' && t.settledBy === 'ai')) return false;
      if (ui.filter === 'noreceipt' && (t.amount > -7500 || t.receiptId)) return false;
      if (ui.filter.indexOf('cat:') === 0 && t.category !== ui.filter.slice(4)) return false;
      if (ui.search && (t.desc + ' ' + t.note).toLowerCase().indexOf(ui.search.toLowerCase()) < 0) return false;
      return true;
    });
    var search = el('input', { type: 'search', class: 'search', placeholder: 'Search', value: ui.search, 'aria-label': 'Search transactions', oninput: function () { ui.search = this.value; clearTimeout(search.t); search.t = setTimeout(function () { render(); var s = document.querySelector('input[type=search]'); if (s) { s.focus(); s.setSelectionRange(s.value.length, s.value.length); } }, 250); } });
    var filters = [['all', 'Everything'], ['questions', 'Questions'], ['ai', 'Sorted by AI'], ['noreceipt', 'Spends over $75 with no receipt']];
    if (ui.filter.indexOf('cat:') === 0 && cat(ui.filter.slice(4))) filters.push([ui.filter, 'Only ' + cat(ui.filter.slice(4)).name]);
    var out = [head('Transactions', [search,
      el('select', { 'aria-label': 'Month', onchange: function () { ui.txMonth = this.value; render(); } }, months.map(function (x) { return el('option', { value: x, text: x === 'all' ? 'All months' : monthName(x), selected: x === ui.txMonth }); })),
      el('select', { 'aria-label': 'Show', onchange: function () { ui.filter = this.value; render(); } }, filters.map(function (f) { return el('option', { value: f[0], text: f[1].replace('$75', money(7500, { maximumFractionDigits: 0 })), selected: f[0] === ui.filter }); }))])];
    var ai = list.filter(function (t) { return t.status === 'sorted' && t.settledBy === 'ai'; });
    if (ai.length) out.push(el('div', { class: 'notice good' }, [el('span', { text: plural(ai.length, 'transaction') + ' here ' + (ai.length === 1 ? 'was' : 'were') + ' sorted by AI. Change any that are wrong; the rest you can mark as checked, and Bookend treats them as your own choices from then on.' }), el('button', { class: 'btn small', type: 'button', text: 'Mark ' + ai.length + ' as checked', onclick: function () { act('POST', '/api/txns/confirm-all', { ids: ai.map(function (t) { return t.id; }) }, 'Marked as checked.'); } })]));
    if (!list.length) return out.concat([el('div', { class: 'card empty' }, [el('p', { text: S.txns.length ? 'Nothing matches.' : 'No transactions yet. Import a bank file to start.' })])]);
    var shown = list.slice(0, 400);
    out.push(el('div', { class: 'card scroll' }, [el('table', {}, [
      el('thead', {}, [el('tr', {}, [el('th', { text: 'Date' }), el('th', { text: 'Description' }), el('th', { text: 'Category' }), el('th', { class: 'r', text: 'Amount' })])]),
      el('tbody', {}, shown.map(function (t) {
        var badges = [];
        if (t.status !== 'sorted') badges.push(el('span', { class: 'badge q', text: 'Question' }));
        if (t.status === 'sorted' && t.settledBy === 'ai') badges.push(el('span', { class: 'badge ai', title: 'Sorted by AI. Choose a category to change it.', text: 'AI' }));
        if (t.receiptId) badges.push(el('span', { class: 'badge r', text: 'Receipt' }));
        var sel = catSelect(t.status === 'sorted' ? t.category : '', function () { var v = this.value; act('PUT', '/api/txns/' + t.id, { category: v }, function (r) { return 'Saved as ' + cat(v).name + '.' + (r.alsoSorted ? ' ' + r.alsoSorted + ' more sorted the same way.' : ''); }); }, t.status === 'sorted' ? null : 'Choose…');
        return el('tr', {}, [el('td', { class: 'num mute', text: niceDate(t.date) }), el('td', {}, [el('span', { class: 'desc', text: t.desc }), badges.length ? el('span', {}, badges) : null, t.note ? el('span', { class: 'sub', text: t.note }) : null]), el('td', {}, [sel]), el('td', { class: 'r' }, [amountCell(t.amount)])]);
      })),
    ]), list.length > shown.length ? el('p', { class: 'mute', text: 'Showing the newest ' + shown.length + ' of ' + list.length + '. Choose a month to see the rest.' }) : null]));
    return out;
  }

  function viewImport() {
    var out = [head('Import a bank file')];
    var acct = el('input', { type: 'text', list: 'accounts', value: (ui.pending && ui.pending.account) || S.accounts[0] || 'Business account', 'aria-label': 'Account' });
    var file = el('input', { type: 'file', accept: '.csv,.txt,.tsv,.ofx,.qfx,.qbo', 'aria-label': 'Bank file' });
    file.addEventListener('change', function () {
      var f = file.files[0];
      if (!f) return;
      if (f.size > 5e6) { toast('That file is too big. Bank files can be up to 5 MB.'); return; }
      var reader = new FileReader();
      reader.onload = function () { ui.pending = { name: f.name, text: String(reader.result), account: acct.value }; preview(); };
      reader.readAsText(f);
    });
    out.push(el('div', { class: 'card form' }, [
      el('p', {}, ['On your bank\'s website, find your business account\'s transactions and choose ', el('b', { text: 'Download' }), ' or ', el('b', { text: 'Export' }), '. Pick CSV, or OFX/QFX (sometimes called Quicken or Money). Importing the same file twice is fine: Bookend skips what it already has.']),
      el('div', { class: 'row' }, [field('Which account is this?', acct), field('Bank file', file)]),
      el('datalist', { id: 'accounts' }, S.accounts.map(function (a) { return el('option', { value: a }); })),
      el('p', { class: 'hint' }, ['No bank file to hand? ', el('a', { href: '../samples/sample-bank.csv', download: 'sample-bank.csv', text: 'Download a sample file' }), ' and import that.']),
    ]));
    if (ui.pending && ui.pending.preview) out.push(previewCard(acct));
    if (S.imports.length) out.push(el('div', { class: 'card' }, [el('h2', { text: 'Files you imported' }), el('table', {}, [el('tbody', {}, S.imports.slice(0, 20).map(function (i) {
      return el('tr', {}, [el('td', {}, [el('span', { class: 'desc', text: i.file }), el('span', { class: 'sub', text: i.account + ' · ' + niceDate(i.at.slice(0, 10)) })]), el('td', { class: 'r mute', text: plural(i.added, 'added', 'added') + (i.duplicates ? ', ' + i.duplicates + ' already here' : '') }), el('td', { class: 'r' }, [el('button', { class: 'btn small danger', type: 'button', text: 'Remove', onclick: function () { if (confirm('Remove the ' + i.added + ' transactions this file added? Your answers for them go too.')) act('DELETE', '/api/imports/' + i.id, undefined, 'Removed.'); } })])]);
    }))])]));
    return out;
  }
  async function preview() {
    var p = ui.pending;
    try { var r = await api('POST', '/api/import/preview', { name: p.name, text: p.text, mapping: p.mapping, dateOrder: p.dateOrder }); p.preview = r.preview; if (!p.mapping && r.preview.mapping) p.mapping = r.preview.mapping; render(); } catch (e) { toast(e.message); }
  }
  function previewCard(acct) {
    var p = ui.pending, pv = p.preview;
    var kids = [el('h2', { text: p.name })];
    if (pv.header) {
      var m = p.mapping || { date: -1, amount: -1, debit: -1, credit: -1, type: -1, ref: -1, desc: [] };
      var colSel = function (key, label, multi) {
        var opts = [el('option', { value: '-1', text: multi ? '(none)' : '(not in this file)' })].concat(pv.header.map(function (h, i) { return el('option', { value: String(i), text: h || 'Column ' + (i + 1), selected: multi ? m.desc[0] === i : m[key] === i }); }));
        return field(label, el('select', { onchange: function () { var v = Number(this.value); p.mapping = Object.assign({}, m, multi ? { desc: v >= 0 ? [v] : [] } : (function () { var o = {}; o[key] = v; return o; })()); preview(); } }, opts));
      };
      kids.push(el('p', { class: 'mute', text: pv.error ? pv.error : 'Bookend worked out these columns. Change them if any are wrong.' }));
      kids.push(el('div', { class: 'row' }, [colSel('date', 'Date'), colSel('desc', 'Description', true), colSel('amount', 'Amount'), colSel('debit', 'Money out (if separate)'), colSel('credit', 'Money in (if separate)')]));
      kids.push(el('div', { class: 'row' }, [field('Dates are written', el('select', { onchange: function () { p.dateOrder = this.value; preview(); } }, [['MDY', 'Month first (03/14/2027)'], ['DMY', 'Day first (14/03/2027)']].map(function (o) { return el('option', { value: o[0], text: o[1], selected: (p.dateOrder || pv.dateOrder) === o[0] }); })))]));
    }
    if (pv.total) {
      kids.push(el('table', {}, [el('tbody', {}, pv.transactions.map(function (t) { return el('tr', {}, [el('td', { class: 'num mute', text: t.date }), el('td', { class: 'desc', text: t.desc }), el('td', { class: 'r' }, [amountCell(t.amount)])]); }))]));
      kids.push(el('p', { class: 'mute', text: 'Showing ' + pv.transactions.length + ' of ' + pv.total + '.' + (pv.skipped ? ' ' + plural(pv.skipped, 'line') + ' without a date or amount will be skipped.' : '') + ' Money out shows as a minus.' }));
      kids.push(el('div', { class: 'acts' }, [el('button', { class: 'btn primary', type: 'button', text: 'Import ' + plural(pv.total, 'transaction'), onclick: async function () {
        this.disabled = true; this.textContent = 'Importing and sorting…';
        var r = await act('POST', '/api/import', { name: p.name, text: p.text, account: acct.value, mapping: p.mapping, dateOrder: p.dateOrder }, function (r) { return 'Added ' + r.imported.added + (r.imported.duplicates ? ' (' + r.imported.duplicates + ' were already here)' : '') + '. ' + sortedReport(r.sorted) + (r.imported.matched ? ' ' + plural(r.imported.matched, 'receipt') + ' matched.' : ''); });
        if (r) { ui.pending = null; location.hash = r.sorted && r.sorted.questions ? '#/questions' : '#/overview'; }
      } }), el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: function () { ui.pending = null; render(); } })]));
    }
    return el('div', { class: 'card form' }, kids);
  }

  function viewReceipts() {
    var out = [head('Receipts')];
    var input = el('input', { type: 'file', accept: '.jpg,.jpeg,.png,.webp,.gif,.pdf', multiple: true, 'aria-label': 'Receipt files' });
    var upload = async function (files) {
      for (var i = 0; i < files.length; i++) {
        var f = files[i];
        if (f.size > 10485760) { toast(f.name + ' is over 10 MB.'); continue; }
        try {
          toast('Adding ' + f.name + '…');
          var r = await api('POST', '/api/receipts', f, { 'X-Filename': encodeURIComponent(f.name) });
          var rec = receipt(r.receipt);
          toast(rec && rec.txnId ? f.name + ' matched ' + txn(rec.txnId).desc + '.' : r.aiError || (rec && rec.total ? 'Added. Choose the transaction it belongs to below.' : 'Added. Type its total and Bookend looks for the transaction.'));
        } catch (e) { toast(e.message); }
      }
      render();
    };
    input.addEventListener('change', function () { upload(input.files); });
    var drop = el('div', { class: 'drop' }, [el('p', {}, [el('b', { text: 'Add receipts' }), ': photos or PDFs, up to 10 MB each. ' + (S.settings.ai.hasKey ? 'Your AI model reads the vendor, date and total.' : 'Add an AI key in Settings to have them read for you, or type the total yourself.')]), input]);
    ['dragover', 'dragenter'].forEach(function (e) { drop.addEventListener(e, function (ev) { ev.preventDefault(); drop.classList.add('over'); }); });
    ['dragleave', 'drop'].forEach(function (e) { drop.addEventListener(e, function () { drop.classList.remove('over'); }); });
    drop.addEventListener('drop', function (ev) { ev.preventDefault(); upload(ev.dataTransfer.files); });
    out.push(drop);
    out.push(el('div', { class: 'gap' }));
    if (!S.receipts.length) out.push(el('p', { class: 'mute', text: 'No receipts yet.' }));
    S.receipts.forEach(function (r) {
      var vendor = el('input', { type: 'text', value: r.vendor, 'aria-label': 'Vendor' });
      var date = el('input', { type: 'date', value: r.date || '', 'aria-label': 'Date' });
      var total = el('input', { type: 'text', inputmode: 'decimal', value: r.total ? (r.total / 100).toFixed(2) : '', placeholder: '0.00', 'aria-label': 'Total' });
      var save = function () {
        var cents = total.value.trim() ? Math.round(parseFloat(total.value.replace(/[^\d.,-]/g, '').replace(',', '.')) * 100) : 0;
        if (isNaN(cents)) { toast('The total needs to be an amount.'); return; }
        act('PUT', '/api/receipts/' + r.id, { vendor: vendor.value, date: date.value, total: cents }, function () { var x = receipt(r.id); return x && x.txnId ? 'Saved and matched.' : 'Saved.'; });
      };
      var t = r.txnId && txn(r.txnId);
      var match;
      if (t) match = el('div', { class: 'matchline' }, [el('span', { class: 'badge r', text: 'Matched' }), el('span', { class: 'desc', text: t.desc }), el('span', { class: 'mute', text: niceDate(t.date) }), amountCell(t.amount), el('button', { class: 'btn small', type: 'button', text: 'Not this one', onclick: function () { act('POST', '/api/receipts/' + r.id + '/match', {}, 'Unmatched.'); } })]);
      else {
        var sugg = (S.suggestions[r.id] || []).map(function (c) { return txn(c.id); }).filter(Boolean);
        match = el('div', { class: 'form' }, [el('span', { class: 'mute', text: sugg.length ? 'Which transaction is this receipt for?' : r.total ? 'No transaction with that amount and date yet. It will match when you import the bank file it\'s in.' : 'Type the total to find its transaction.' })].concat(sugg.map(function (s) {
          return el('div', { class: 'matchline' }, [el('span', { class: 'desc', text: s.desc }), el('span', { class: 'mute', text: niceDate(s.date) }), amountCell(s.amount), el('button', { class: 'btn small', type: 'button', text: 'This one', onclick: function () { act('POST', '/api/receipts/' + r.id + '/match', { txnId: s.id }, 'Matched.'); } })]);
        })));
      }
      var url = receiptUrl(r);
      out.push(el('div', { class: 'card receipt' }, [
        el('div', { class: 'form' }, [el('div', {}, [el('span', { class: 'desc', text: r.name }), el('span', { class: 'sub', text: (r.readBy === 'ai' ? 'Read by AI. Check the total. ' : '') + 'Added ' + niceDate(r.addedAt.slice(0, 10)) })]),
          el('div', { class: 'fields' }, [field('Vendor', vendor), field('Date', date), field('Total', total)]),
          match]),
        el('div', { class: 'acts stack' }, [el('button', { class: 'btn small primary', type: 'button', text: 'Save', onclick: save }), url ? el('a', { class: 'btn small', href: url, target: '_blank', rel: 'noopener', text: 'Open' }) : null, S.settings.ai.hasKey && !DEMO ? el('button', { class: 'btn small', type: 'button', text: 'Read again', onclick: function () { act('POST', '/api/receipts/' + r.id + '/read', {}, 'Read again.'); } }) : null, el('button', { class: 'btn small danger', type: 'button', text: 'Delete', onclick: function () { if (confirm('Delete ' + r.name + '?')) act('DELETE', '/api/receipts/' + r.id, undefined, 'Deleted.'); } })]),
      ]));
    });
    return out;
  }

  function viewRules() {
    var out = [head('Categories and rules')];
    var match = el('input', { type: 'text', placeholder: 'e.g. gusto', 'aria-label': 'Text to look for' });
    var sel = catSelect('', null, 'Choose a category');
    var dir = el('select', { 'aria-label': 'Money in or out' }, [['any', 'Money in or out'], ['in', 'Money in only'], ['out', 'Money out only']].map(function (o) { return el('option', { value: o[0], text: o[1] }); }));
    out.push(el('div', { class: 'card form' }, [el('h2', { text: 'Rules' }), el('p', { class: 'mute', text: 'A rule always wins. Bookend also learns from every answer you give, so you only need rules for payees whose names change, such as payroll or a payment processor.' }),
      el('div', { class: 'row' }, [field('When the description contains', match), field('Put it in', sel), field('For', dir), el('button', { class: 'btn primary', type: 'button', text: 'Add rule', onclick: function () { if (!sel.value) { toast('Choose a category.'); return; } act('POST', '/api/rules', { match: match.value, category: sel.value, direction: dir.value }, function (r) { return 'Rule added.' + (r.applied ? ' It sorted ' + plural(r.applied, 'transaction') + '.' : ''); }); } })]),
      S.rules.length ? el('table', {}, [el('tbody', {}, S.rules.map(function (r) {
        return el('tr', {}, [el('td', {}, ['“', el('b', { text: r.match }), '”']), el('td', { text: '→ ' + (cat(r.category) ? cat(r.category).name : r.category) }), el('td', { class: 'mute', text: r.direction === 'in' ? 'money in' : r.direction === 'out' ? 'money out' : 'in or out' }), el('td', { class: 'r' }, [el('button', { class: 'btn small danger', type: 'button', text: 'Delete', onclick: function () { act('DELETE', '/api/rules/' + r.id, undefined, 'Rule deleted. What it sorted stays as it is.'); } })])]);
      }))]) : null]));
    var name = el('input', { type: 'text', placeholder: 'e.g. Ingredients', 'aria-label': 'New category' });
    var kind = el('select', { 'aria-label': 'Kind' }, [['expense', 'Money out'], ['income', 'Money in'], ['transfer', 'Not counted: transfer'], ['personal', 'Not counted: personal']].map(function (o) { return el('option', { value: o[0], text: o[1] }); }));
    var used = {};
    S.txns.forEach(function (t) { if (t.category) used[t.category] = (used[t.category] || 0) + 1; });
    out.push(el('div', { class: 'card form' }, [el('h2', { text: 'Categories' }), el('p', { class: 'mute', text: 'Match these to the ones your accountant uses, and exports line up with their books.' }),
      el('div', { class: 'row' }, [field('New category', name), field('It counts as', kind), el('button', { class: 'btn primary', type: 'button', text: 'Add', onclick: function () { act('POST', '/api/categories', { name: name.value, kind: kind.value }, 'Added.'); } })]),
      el('table', {}, [el('tbody', {}, S.categories.map(function (c) {
        return el('tr', {}, [el('td', { class: 'desc', text: c.name }), el('td', { class: 'mute', text: KIND[c.kind] + (c.kind === 'transfer' ? ' (transfer)' : c.kind === 'personal' ? ' (personal)' : '') }), el('td', { class: 'mute r', text: used[c.id] ? plural(used[c.id], 'transaction') : '' }), el('td', { class: 'r' }, [
          el('button', { class: 'btn small', type: 'button', text: 'Rename', onclick: function () { var n = prompt('New name for ' + c.name, c.name); if (n) act('PUT', '/api/categories/' + c.id, { name: n }, 'Renamed.'); } }),
          ' ', el('button', { class: 'btn small danger', type: 'button', text: 'Delete', disabled: Boolean(used[c.id]), title: used[c.id] ? 'Move its transactions first' : null, onclick: function () { act('DELETE', '/api/categories/' + c.id, undefined, 'Deleted.'); } })])]);
      }))])]));
    return out;
  }

  function viewSettings() {
    var s = S.settings;
    var business = el('textarea', { rows: 3, placeholder: 'e.g. A bakery and café with 6 staff, selling at the counter and wholesale.' });
    business.value = s.business;
    var currency = el('input', { type: 'text', value: s.currency, maxlength: 3 });
    var locale = el('select', {}, [['en-US', 'English (US): 1,234.56'], ['en-GB', 'English (UK): 1,234.56'], ['en-IN', 'English (India): 1,23,456.78'], ['de-DE', 'Deutsch: 1.234,56'], ['fr-FR', 'Français: 1 234,56'], ['es-ES', 'Español: 1.234,56'], ['nl-NL', 'Nederlands: 1.234,56']].map(function (o) { return el('option', { value: o[0], text: o[1], selected: o[0] === s.locale }); }));
    var provider = el('select', { disabled: s.ai.keyFromServer }, [['anthropic', 'Claude (Anthropic)'], ['openai', 'OpenAI']].map(function (o) { return el('option', { value: o[0], text: o[1], selected: o[0] === s.ai.provider }); }));
    var key = el('input', { type: 'password', autocomplete: 'off', placeholder: s.ai.hasKey ? 'A key is saved. Type a new one to replace it.' : 'Paste your API key', disabled: s.ai.keyFromServer });
    var model = el('input', { type: 'text', value: s.ai.model, placeholder: s.ai.provider === 'openai' ? 'gpt-4o-mini' : 'claude-opus-5-5' });
    var threshold = el('select', {}, [[0.7, 'Fairly sure (70%)'], [0.8, 'Sure (80%)'], [0.9, 'Very sure (90%)'], [1, 'Never: ask me about every new payee']].map(function (o) { return el('option', { value: String(o[0]), text: o[1], selected: Number(o[0]) === s.threshold }); }));
    var limit = el('input', { type: 'number', min: 0, max: 100000, value: s.monthlyAiLimit });
    return [head('Settings'),
      el('div', { class: 'card form' }, [el('h2', { text: 'Your business' }), field('What the business does', business, 'One or two sentences. The AI model reads this to sort new payees better.'), el('div', { class: 'row' }, [field('Currency', currency, 'A code such as USD, GBP or EUR'), field('Number style', locale)]),
        el('div', { class: 'acts' }, [el('button', { class: 'btn primary', type: 'button', text: 'Save', onclick: function () { act('PUT', '/api/settings', { business: business.value, currency: currency.value, locale: locale.value }, 'Saved.'); } })])]),
      el('div', { class: 'card form' }, [el('h2', { text: 'AI sorting' }),
        el('p', { class: 'mute', text: 'Optional. With a key, Bookend sends the date, description and amount of transactions from payees it hasn\'t seen before, plus your categories and a few of your past choices, to the AI service you pick. Receipts you add are sent so the AI can read them. Nothing else leaves your server. You pay the AI service for what you use; sorting a month for a small business is usually a few requests.' }),
        s.ai.keyFromServer ? el('p', { class: 'notice good', text: 'The key is set on the server (BOOKEND_AI_KEY), so it isn\'t changed here.' }) : null,
        el('div', { class: 'row' }, [field('Service', provider), field('API key', key), field('Model', model, 'Leave empty for the default')]),
        el('div', { class: 'row' }, [field('Sort by AI when it is', threshold, 'Below this it asks you instead'), field('AI requests a month, at most', limit, 'Used this month: ' + s.aiUsed)]),
        el('div', { class: 'acts' }, [el('button', { class: 'btn primary', type: 'button', text: 'Save', onclick: function () {
          var body = { threshold: Number(threshold.value), monthlyAiLimit: Number(limit.value), ai: { model: model.value } };
          if (!s.ai.keyFromServer) { body.ai.provider = provider.value; if (key.value) body.ai.key = key.value; }
          act('PUT', '/api/settings', body, 'Saved.');
        } }), s.ai.hasKey && !s.ai.keyFromServer ? el('button', { class: 'btn danger', type: 'button', text: 'Remove key', onclick: function () { act('PUT', '/api/settings', { ai: { key: '' } }, 'Key removed.'); } }) : null,
        el('button', { class: 'btn', type: 'button', text: 'Sort waiting transactions now', onclick: function () { act('POST', '/api/sort', {}, function (r) { return sortedReport(r.sorted) || 'Nothing new to sort.'; }); } })])]),
      DEMO ? null : el('div', { class: 'card' }, [el('h2', { text: 'Sign out' }), el('button', { class: 'btn', type: 'button', text: 'Sign out', onclick: async function () { await fetch('/api/logout', { method: 'POST', headers: { 'X-Bookend': '1' } }); location.reload(); } })]),
    ];
  }

  /* ------------------------------------------------------------ routing */
  var VIEWS = { overview: viewOverview, questions: viewQuestions, transactions: viewTransactions, import: viewImport, receipts: viewReceipts, rules: viewRules, settings: viewSettings };
  function readRoute() {
    var parts = location.hash.replace(/^#\/?/, '').split('/');
    route = { view: VIEWS[parts[0]] ? parts[0] : 'overview', arg: parts[1] || null };
  }
  function render() {
    if (!S) return;
    var main = $('main');
    var y = window.scrollY;
    main.replaceChildren.apply(main, VIEWS[route.view]().filter(Boolean));
    document.querySelectorAll('[data-nav]').forEach(function (a) { if (a.dataset.nav === route.view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    var open = S.txns.filter(function (t) { return t.status !== 'sorted'; }).length;
    $('q-count').hidden = !open;
    $('q-count').textContent = open;
    $('biz-name').textContent = S.settings.business ? S.settings.business.split(/[.,]/)[0] : '';
    document.title = 'Bookend';
    window.scrollTo(0, y);
  }
  window.addEventListener('hashchange', function () { readRoute(); render(); window.scrollTo(0, 0); $('main').focus({ preventScroll: true }); });

  async function boot() {
    if (DEMO) { $('demo-bar').hidden = false; demoSeed(); S = demoState(); }
    else await api('GET', '/api/state');
    $('login').hidden = true;
    $('shell').hidden = false;
    readRoute();
    render();
  }
  boot().catch(function (e) { if (!$('login').hidden) return; document.body.appendChild(el('p', { class: 'error pad', text: e.message })); });
})();
