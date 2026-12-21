// Makes site/shared/engine.js: the code in src/ joined for the browser.
// The demo on GitHub Pages runs the real import, sorting, receipt and summary code with it,
// on a pretend disk that lives in the browser tab. Don't edit the copy; run "npm run build".
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODULES = ['categorise', 'importers', 'receipts', 'ledger', 'summary', 'sorting', 'api'];

// The few Node calls that src/ledger.js makes, done in memory. The demo only needs a hash to spot
// a file imported twice, so a quick one stands in for SHA-256 here.
const SHIMS = `var disk = new Map();
var nodeFs = {
  mkdirSync: function () {},
  writeFileSync: function (f, data) { disk.set(f, data); },
  renameSync: function (a, b) { disk.set(b, disk.get(a)); disk.delete(a); },
  readFileSync: function (f) { if (!disk.has(f)) { var e = new Error('missing'); e.code = 'ENOENT'; throw e; } return disk.get(f); },
  rmSync: function (f) { disk.delete(f); },
};
var nodePath = {
  join: function () { return Array.prototype.slice.call(arguments).join('/'); },
  basename: function (p) { return String(p).split(/[\\\\/]/).pop(); },
  extname: function (p) { var b = nodePath.basename(p), i = b.lastIndexOf('.'); return i > 0 ? b.slice(i) : ''; },
};
function quickHash(s) {
  var out = '';
  for (var seed = 0; seed < 3; seed++) {
    var h = (0x811c9dc5 ^ (seed * 0x9e3779b9)) >>> 0;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    out += h.toString(16).padStart(8, '0');
  }
  return out;
}
var nodeCrypto = {
  randomBytes: function (n) {
    var a = crypto.getRandomValues(new Uint8Array(n));
    return { toString: function (enc) {
      if (enc === 'hex') return Array.from(a, function (x) { return x.toString(16).padStart(2, '0'); }).join('');
      return btoa(String.fromCharCode.apply(null, a)).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
    } };
  },
};
nodeCrypto.createHash = function () { var text = ''; return { update: function (s) { text += s; return this; }, digest: function () { return quickHash(text); } }; };
var process = { pid: 1 };`;

export function browserEngine() {
  const parts = MODULES.map((name) => {
    let src = fs.readFileSync(path.join(root, 'src', `${name}.js`), 'utf8');
    const names = [...src.matchAll(/^export (?:const|async function|function|class) (\w+)/gm)].map((m) => m[1]);
    src = src
      .replace(/^import (\w+) from 'node:(\w+)';$/gm, (_, v, mod) => `const ${v} = node${mod[0].toUpperCase()}${mod.slice(1)};`)
      .replace(/^import \{([^}]+)\} from '\.\/(\w+)\.js';$/gm, (_, list, mod) => `const {${list}} = mods.${mod};`)
      .replace(/^export \{[^}]*\};$/gm, '')
      .replace(/^export /gm, '');
    if (/^\s*(import|export)\b/m.test(src)) throw new Error(`src/${name}.js has an import or export that this build can't join.`);
    return `mods.${name} = (function () {\n${src}\nreturn { ${names.join(', ')} };\n})();`;
  });
  return `// Made from src/ by scripts/build-engine.mjs. Don't edit this copy; run "npm run build".\n(function () {\n'use strict';\n${SHIMS}\nvar mods = {};\n${parts.join('\n')}\nwindow.BookendEngine = { Ledger: mods.ledger.Ledger, InputError: mods.ledger.InputError, handle: mods.api.handle, appState: mods.api.appState, sortNew: mods.sorting.sortNew, importFile: mods.importers.importFile, candidates: mods.receipts.candidates, transactionsCsv: mods.summary.transactionsCsv, summaryCsv: mods.summary.summaryCsv, monthSummary: mods.summary.monthSummary, RECEIPT_TYPES: mods.receipts.RECEIPT_TYPES, disk: disk };\n})();\n`;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  fs.mkdirSync(path.join(root, 'site/shared'), { recursive: true });
  fs.writeFileSync(path.join(root, 'site/shared/engine.js'), browserEngine());
  console.log('site/shared/engine.js');
}
