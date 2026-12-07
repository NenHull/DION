'use strict';

/**
 * Size of the browser bundle (browser/dion.browser.mjs), compared with
 * TOON (@toon-format/toon, devDependency), raw and compressed.
 *
 * With no minifier in the dependencies, the "no comments" measure strips
 * comments, indentation and blank lines with a simple tokenizer (strings,
 * templates and regexes preserved) — what a minifier does before shortening
 * names. Both sides go through the same process. The reduced bundle is
 * imported and checked against the original on sample documents, so the
 * measure does not come from a broken file.
 *
 * It also measures the core (browser/dion.core.mjs, `dion-notation/core`: only
 * text parse and stringify, without GBNF, LLM guide, HMAC, nonce, @Model or
 * streaming).
 *
 * Usage: npm run measure:bundle [-- --json]
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const os = require('node:os');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const BUNDLE = path.join(ROOT, 'browser', 'dion.browser.mjs');
const CORE = path.join(ROOT, 'browser', 'dion.core.mjs');
const TOON = path.join(ROOT, 'node_modules', '@toon-format', 'toon', 'dist', 'index.mjs');

// ── Removing comments and indentation ──────────────────────────────────────────

const REGEX_BEFORE = new Set('(,=:[!&|?{};+-*%<>~^'.split(''));
const REGEX_KEYWORDS = /(?:^|[^\w$])(?:return|typeof|case|do|else|in|of|new|delete|void|throw|instanceof|yield|await)$/;

/** Strips comments; keeps strings, templates and regexes as they are. */
function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  const braces = []; // brace depth of each `${` opened in a template
  let depth = 0;
  const lastSignificant = () => {
    let j = out.length - 1;
    while (j >= 0 && /\s/.test(out[j])) j--;
    return j < 0 ? '' : out.slice(Math.max(0, j - 12), j + 1);
  };
  const copyTemplate = () => { // from the character after '`'
    while (i < n) {
      const c = src[i];
      if (c === '\\') { out += c + src[i + 1]; i += 2; continue; }
      if (c === '`') { out += c; i++; return true; }
      if (c === '$' && src[i + 1] === '{') { out += '${'; i += 2; braces.push(depth); depth = 0; return false; }
      out += c; i++;
    }
    return true;
  };
  while (i < n) {
    const c = src[i];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
    } else if (c === '`') {
      out += c; i++;
      copyTemplate();
    } else if (c === '{') {
      depth++; out += c; i++;
    } else if (c === '}') {
      if (depth === 0 && braces.length) { // end of `${...}`: back to the template
        depth = braces.pop();
        out += c; i++;
        copyTemplate();
      } else { depth--; out += c; i++; }
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i++;
    } else if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
      out += ' ';
    } else if (c === '/') {
      const before = lastSignificant();
      const prev = before[before.length - 1] || '';
      if (prev === '' || REGEX_BEFORE.has(prev) || REGEX_KEYWORDS.test(before)) {
        let j = i + 1;
        let inClass = false;
        while (j < n) {
          const d = src[j];
          if (d === '\\') { j += 2; continue; }
          if (d === '[') inClass = true;
          else if (d === ']') inClass = false;
          else if (d === '/' && !inClass) break;
          j++;
        }
        j++;
        while (j < n && /[a-z]/.test(src[j])) j++;
        out += src.slice(i, j);
        i = j;
      } else { out += c; i++; }
    } else { out += c; i++; }
  }
  return out;
}

/** Comments, indentation and blank lines removed (line breaks stay, because of ASI). */
function reduce(src) {
  return stripComments(src).split('\n').map((l) => l.trim()).filter(Boolean).join('\n') + '\n';
}

const sizes = (text) => {
  const b = Buffer.from(text);
  return {
    bytes: b.length,
    gzip: zlib.gzipSync(b, { level: 9 }).length,
    brotli: zlib.brotliCompressSync(b, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }).length,
  };
};

// ── Checking the reduced bundle ──────────────────────────────────────────

/** Example and conformance documents (valid and invalid). */
function sampleDocs() {
  const docs = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, f.name);
      if (f.isDirectory()) walk(p);
      else if (f.name.endsWith('.dion')) docs.push(fs.readFileSync(p, 'utf8'));
    }
  };
  walk(path.join(ROOT, 'examples'));
  walk(path.join(ROOT, 'conformance'));
  docs.push('@Table[t] #id|$name|?active|*when\n1|Ana|1|2026-01-01T00:00:00Z\n2|"a\\|b"|0|~\n');
  docs.push('@Struct[s]\nporta=8080\n+db:\n host=x\n+itens[] $sku|#qtd\n A|1\n');
  return docs;
}

/** Imports the reduced bundle and checks that it does the same as the original. */
async function checkReduced(file, reducedText, docs) {
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dion-bundle-')), 'dion.min.mjs');
  fs.writeFileSync(tmp, reducedText);
  try {
    const original = (await import(pathToFileURL(file).href)).default;
    const reduced = (await import(pathToFileURL(tmp).href)).default;
    const run = (D, t) => {
      try {
        const doc = D.parseDocument(t);
        return JSON.stringify([doc.data, D.stringify(doc), D.stringify(doc, { profile: 'llm' }), D.validate(t).valid, D.llmGuide ? D.llmGuide(t) : '']);
      } catch (e) {
        return `ERR ${e.code} ${e.line}:${e.column}`;
      }
    };
    for (const t of docs) {
      if (run(original, t) !== run(reduced, t)) throw new Error(`${path.basename(file)} reduced diverges from the original on:\n${t}`);
    }
  } finally {
    fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
  }
}

// ── Report ───────────────────────────────────────────────────────────────

(async () => {
  const docs = sampleDocs();
  const rows = [];
  for (const [name, file] of [['DION (dion-notation/browser)', BUNDLE], ['DION (dion-notation/core)', CORE]]) {
    const text = fs.readFileSync(file, 'utf8');
    const reduced = reduce(text);
    await checkReduced(file, reduced, docs);
    rows.push([name, sizes(text), sizes(reduced)]);
  }
  const checked = docs.length;
  if (fs.existsSync(TOON)) {
    const toon = fs.readFileSync(TOON, 'utf8');
    rows.push(['TOON (@toon-format/toon)', sizes(toon), sizes(reduce(toon))]);
  }
  const kb = (x) => `${(x / 1024).toFixed(1)} KB`;
  console.log(`Reduced bundle checked against the original on ${checked} documents.\n`);
  console.log('| entry point | raw | gzip | no comments | no comments + gzip | no comments + brotli |');
  console.log('|---|---|---|---|---|---|');
  for (const [name, raw, red] of rows) {
    console.log(`| ${name} | ${kb(raw.bytes)} | ${kb(raw.gzip)} | ${kb(red.bytes)} | **${kb(red.gzip)}** | ${kb(red.brotli)} |`);
  }

  if (process.argv.includes('--json')) {
    const out = Object.fromEntries(rows.map(([name, raw, red]) => [name, { raw, reduced: red }]));
    console.log(JSON.stringify(out, null, 2));
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
