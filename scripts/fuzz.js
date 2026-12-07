'use strict';

/**
 * DION fuzzer: random documents, checked against the reference
 * parser (src/parser/parser.js) and against invariants.
 *
 * Usage:
 *   npm run fuzz                          # every target, ~1 min
 *   npm run fuzz -- --target mirror       # a single target
 *   npm run fuzz -- --n 200000 --seed 7   # more documents / another seed
 *
 * Targets:
 *   mirror       DION.parse (the @Table mirror, also inside documents
 *                with other blocks) × reference parser: same data and
 *                same errors (code, line, column). Also
 *                DION.parseTable (columnar mirror) × parseTableColumnar.
 *   llm          DION.parseDocument with the shape-cache learning configs in the
 *                llm profile (k=v), with swapped values × reference.
 *   round-trip   stringify (canonical and llm) and parse return the same as
 *                JSON.parse(JSON.stringify(data)), or stringify refuses
 *                with a TypeError.
 *   robustness   mangled valid documents and random bytes: DION.parse ×
 *                reference; every error is a DION error with a code; validate
 *                agrees with parse.
 *   native       only with the Rust accelerator: the binding called directly
 *                (parseDocumentNative and validateNative) only accepts what JS
 *                accepts, with the same data; DION.parseDocumentNative and
 *                DION.parseTable give the same result or error as JS.
 *
 * On a divergence, it prints the document, the seed and the target, and exits with 1.
 */

const DION = require('../src');
const { parse: ref, parseTableColumnar: refTable } = require('../src/parser/parser');
const shapeCache = require('../src/shape-cache');

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? def : args[i + 1];
};
const SEED = Number(opt('seed', Date.now() % 1e9));
const N = Number(opt('n', 20000));
const ONLY = opt('target', null);

let seed = SEED;
/** mulberry32: fast and reproducible from the seed. */
const rnd = () => {
  seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (a) => a[Math.floor(rnd() * a.length)];
const BS = '\\';

const outcome = (fn, t) => {
  try {
    return JSON.stringify(fn(t));
  } catch (e) {
    if (!e || typeof e.code !== 'string' || !(e.code in DION.ERROR_CODES)) {
      return `EXCEPTION ${e && e.name}: ${e && e.message}`;
    }
    return `ERR ${e.code} ${e.line}:${e.column}`;
  }
};

/** JSON with each object's keys in alphabetical order. */
function sortedJSON(v) {
  if (Array.isArray(v)) return `[${v.map(sortedJSON).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${sortedJSON(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

function fail(target, what, text, a, b) {
  console.error(`\nDIVERGENCE in target "${target}" (${what}), seed ${SEED}`);
  console.error(`document: ${JSON.stringify(text)}`);
  console.error(`got:       ${a}`);
  if (b !== undefined) console.error(`expected:  ${b}`);
  console.error(`reproduce: npm run fuzz -- --target ${target} --seed ${SEED} --n ${N}`);
  process.exit(1);
}

// ── Generators ───────────────────────────────────────────────────────────────

const TEXTS = ['a', 'Ana Silva', '', ' x', 'a|b', 'a, b', '[x]', '~', '1', '"q"', 'ç', '-', '- y', '#h', '$s', BS,
  'x:y', '//c', '@x', 'São Paulo', '😀', 'tab\there', 'line\nbreak'];
const KINDS = ['#', '?', '*', '$'];
const scalarOf = (k) => {
  switch (k) {
    case '#': return pick([0, 1, -2, 2.5, 1e21, 123456789012345, -0.5, null]);
    case '?': return pick([true, false, null]);
    case '*': return pick(['2026-01-01T00:00:00Z', '2026-12-31T23:59:59.5+03:00', null]);
    default: return pick(TEXTS.concat([null]));
  }
};

/** Table shape: scalar columns, a list column, nested object and list. */
function tableShape(depth) {
  const cols = [];
  const n = 1 + Math.floor(rnd() * 3);
  for (let i = 0; i < n; i++) {
    const r = rnd();
    const name = pick(['id', 'name', 'q', 'x', 'tags', 'c', '1']);
    if (r < 0.55 || depth > 2) cols.push({ name, k: pick(KINDS) });
    else if (r < 0.7) cols.push({ name, list: pick(KINDS) });
    else if (r < 0.85) cols.push({ name, obj: tableShape(depth + 1).filter((c) => !c.items) });
    else cols.push({ name, items: tableShape(depth + 1) });
  }
  return cols;
}
function tableRow(cols) {
  const o = {};
  for (const c of cols) {
    if (c.k) o[c.name] = scalarOf(c.k);
    else if (c.list) {
      o[c.name] = rnd() < 0.2 ? null : Array.from({ length: Math.floor(rnd() * 3) }, () => {
        const v = scalarOf(c.list);
        return v === null && c.list === '$' ? 'z' : v;
      });
    } else if (c.obj) o[c.name] = tableRow(c.obj);
    else o[c.name] = Array.from({ length: Math.floor(rnd() * 3) }, () => tableRow(c.items));
  }
  return o;
}

/** Any value: objects, lists of objects, simple lists, dates. */
const KEYS = ['a', 'id', 'name', 'k_2', 'ç', 'x y', 'port', '9k'];
function anyValue(depth) {
  const r = rnd();
  if (r < 0.2) return pick([0, 1, -2.5, 1e21, 0.1, 123456789]);
  if (r < 0.3) return rnd() < 0.5;
  if (r < 0.35) return null;
  if (r < 0.4) return new Date(Date.UTC(2020 + Math.floor(rnd() * 10), Math.floor(rnd() * 12), 1 + Math.floor(rnd() * 28)));
  if (r < 0.6 || depth > 2) return pick(TEXTS);
  if (r < 0.72) return anyObject(depth + 1);
  if (r < 0.85) return Array.from({ length: Math.floor(rnd() * 4) }, () => anyObject(depth + 1));
  const k = pick(KINDS);
  return Array.from({ length: Math.floor(rnd() * 4) }, () => scalarOf(k));
}
function anyObject(depth) {
  const o = {};
  const n = 1 + Math.floor(rnd() * 4);
  for (let i = 0; i < n; i++) o[pick(KEYS)] = anyValue(depth);
  return o;
}

function mutate(t) {
  const ops = [
    () => t.replace(/\n {2}/, '\n   '), () => t.replace(/\n {2}/, '\n'), () => t.replace(' | ', ' || '),
    () => t.replace(/\n/, '\n// c\n'), () => t.replace(/\n/g, '\r\n'), () => t.replace('[', `[${BS}`),
    () => t.replace(/\n([^\n]*)\n/, '\n$1\n\t\n'), () => `${t}  x | y\n`, () => t.replace(/\|[^|\n]*\n/, '\n'),
    () => t.replace(']', ''), () => t.replace(/(\n\s*)/, '$1$a = 1$1'), () => t.replace('1', '01'), () => `${t}\n\n   \n`,
    () => t.replace(/\n/, '\n\r'), () => t.replace(/\n(?=.)/, '\n- '), () => t.replace(/=/, ''), () => `﻿${t}`,
    () => t.replace(/\n/, '\n--\n'), () => t.slice(0, Math.floor(rnd() * t.length)),
    () => { const i = Math.floor(rnd() * t.length); return t.slice(0, i) + pick([' ', '\t', '|', '\\', '"', '\n', '@', '+', '[]', '(']) + t.slice(i); },
  ];
  return pick(ops)();
}

// ── Targets ───────────────────────────────────────────────────────────────────

const TARGETS = {
  mirror(n) {
    let done = 0;
    for (let i = 0; i < n; i++) {
      const cols = tableShape(0);
      const rows = Array.from({ length: Math.floor(rnd() * 5) }, () => tableRow(cols));
      let t;
      try {
        t = DION.stringify({ metadata: {}, data: { t: rows } }, { profile: rnd() < 0.5 ? 'llm' : 'canonical' });
      } catch {
        continue; // a shape stringify refuses
      }
      if (rnd() < 0.4) t = mutate(t);
      const a = outcome((x) => DION.parse(x), t);
      const b = outcome(ref, t);
      if (a !== b) fail('mirror', 'table', t, a, b);
      const ta = outcome((x) => DION.parseTable(x), t);
      const tb = outcome(refTable, t);
      if (ta !== tb) fail('mirror', 'parseTable (columnar)', t, ta, tb);
      const m = `@Struct[before]\n$v = 1\n${t}${rnd() < 0.5 ? '@Struct[after]\n#k = 2\n' : ''}`;
      const c = outcome((x) => DION.parse(x), m);
      const d = outcome(ref, m);
      if (c !== d) fail('mirror', 'table among other blocks', m, c, d);
      done++;
    }
    return `${done} tables`;
  },

  llm(n) {
    const VALS = ['1', '-0', '007', '+1', '1e999', '1e3', '3.5', '.5', 'true', 'false', 'True', '~', '', ' x ', 'text',
      'a=b', 'a | b', '- x', '//x', '@x', '$x', '[a, b]', '[a, b', '[]', `x${BS}q`, `a${BS},b`, '2026-07-30T14:00:00Z',
      'São Paulo', '😀', 'x'.repeat(40), '  ', '\t1', '1\t'];
    const revalue = (t) => {
      const lines = t.split('\n');
      for (let k = 0; k < 4; k++) {
        const i = Math.floor(rnd() * lines.length);
        const eq = lines[i].indexOf('=');
        if (eq > 0 && /^ *[A-Za-z0-9_\u0080-￿]/.test(lines[i])) lines[i] = lines[i].slice(0, eq + 1) + (rnd() < 0.3 ? ' ' : '') + pick(VALS);
      }
      return lines.join('\n');
    };
    let docs = 0;
    const rounds = Math.ceil(n / 6);
    for (let i = 0; i < rounds; i++) {
      if (rnd() < 0.05) shapeCache.resetShapeCache();
      const data = {};
      const nb = 1 + Math.floor(rnd() * 3);
      for (let b = 0; b < nb; b++) {
        const o = {};
        const nk = 1 + Math.floor(rnd() * 6);
        for (let k = 0; k < nk; k++) {
          const key = pick(KEYS) + (rnd() < 0.5 ? k : '');
          const r = rnd();
          o[key] = r < 0.15 ? anyObject(2) : pick([0, 1, -2.5, 1e21, true, false, null, '', 'text', '007', 'true', '~', 'a=b', 'x y', '1e3']);
        }
        data[`block${b}`] = o;
      }
      let base;
      try {
        base = DION.stringify({ metadata: {}, data }, { profile: 'llm' });
      } catch {
        continue;
      }
      if (rnd() < 0.2) base = base.replace(/\n/g, '\r\n');
      for (let r = 0; r < 6; r++) {
        const t = r < 2 ? base : revalue(base);
        const a = outcome((x) => DION.parseDocument(x), t);
        const b = outcome(ref, t);
        if (a !== b) fail('llm', 'shape-cache', t, a, b);
        docs++;
      }
    }
    return `${docs} configs`;
  },

  'round-trip'(n) {
    let done = 0;
    let refused = 0;
    for (let i = 0; i < n; i++) {
      const data = {};
      const nb = 1 + Math.floor(rnd() * 3);
      for (let b = 0; b < nb; b++) {
        const r = rnd();
        data[`b${b}`] = r < 0.4 ? anyObject(0) : r < 0.8 ? Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => anyObject(1)) : pick(TEXTS);
      }
      // Top-level text without a line break comes back inside @Struct[data].
      const shape = {};
      for (const [k, v] of Object.entries(data)) {
        if (typeof v === 'string' && !v.includes('\n')) (shape.data ??= {})[k] = v;
        else shape[k] = v;
      }
      // Without key order: in a table, every row follows the order of the 1st one.
      const expected = sortedJSON(JSON.parse(JSON.stringify(shape)));
      for (const profile of ['canonical', 'llm']) {
        let text;
        try {
          text = DION.stringify(data, { profile });
        } catch (e) {
          if (!(e instanceof TypeError)) fail('round-trip', `stringify ${profile} threw ${e && e.name}`, expected, e && e.message);
          refused++;
          continue;
        }
        const back = outcome((x) => JSON.parse(sortedJSON(JSON.parse(JSON.stringify(DION.parse(x).data)))), text);
        // Every document is compared: skipping the ones with top-level text hid
        // every other difference in a third of them.
        if (back !== expected) fail('round-trip', `profile ${profile}`, text, back, expected);
        done++;
      }
    }
    return `${done} documents (${refused} refused by stringify with a TypeError)`;
  },

  robustness(n) {
    let done = 0;
    for (let i = 0; i < n; i++) {
      let t;
      if (rnd() < 0.15) {
        t = Array.from({ length: Math.floor(rnd() * 40) }, () => pick(['@', 'Struct', 'Table', '[x]', '\n', ' ', '$', '#', '=', '|',
          '-', '+', ':', '(', ')', '[]', '~', '1', 'a', '"', '\\', '\r', '\t', '>', '//', '%', '&', '*', '?', ' ', 'é'])).join('');
      } else {
        const data = { s: anyObject(0), t: Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => anyObject(1)) };
        try {
          t = DION.stringify(data, { profile: rnd() < 0.5 ? 'llm' : 'canonical' });
        } catch {
          continue;
        }
        const k = 1 + Math.floor(rnd() * 3);
        for (let j = 0; j < k; j++) t = mutate(t);
      }
      const a = outcome((x) => DION.parse(x), t);
      const b = outcome(ref, t);
      if (a.startsWith('EXCEPTION')) fail('robustness', 'an error that is not from DION', t, a);
      if (a !== b) fail('robustness', 'parse × reference', t, a, b);
      const valid = DION.validate(t).valid;
      if (valid !== !a.startsWith('ERR')) fail('robustness', 'validate × parse', t, `validate=${valid}`, a);
      done++;
    }
    return `${done} documents`;
  },

  // The Rust accelerator's functions called directly, without DION.parse's
  // detours: the generic read (parseDocumentNative), the validator
  // (validateNative) and the columnar table (parseTable). Only runs with the
  // accelerator installed (DION_NATIVE_PATH or dion-notation-native).
  native(n) {
    if (!DION.isNativeAvailable()) return 'no accelerator, skipped';
    const { validateNative, parseDocumentNative: rawParse } = require('../src/native');
    const { parseTableColumnar: refColumnar } = require('../src/parser/parser');
    let done = 0;
    for (let i = 0; i < n; i++) {
      let t;
      const r = rnd();
      try {
        if (r < 0.4) {
          const cols = tableShape(rnd() < 0.5 ? 3 : 0); // 3: simple columns only
          t = DION.stringify({ metadata: {}, data: { t: Array.from({ length: Math.floor(rnd() * 5) }, () => tableRow(cols)) } },
            { profile: rnd() < 0.5 ? 'llm' : 'canonical' });
        } else if (r < 0.85) {
          t = DION.stringify({ s: anyObject(0), t: Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => anyObject(1)) },
            { profile: rnd() < 0.5 ? 'llm' : 'canonical' });
        } else {
          t = Array.from({ length: Math.floor(rnd() * 40) }, () => pick(['@', 'Struct', 'Table', 'Blob', '[x]', '\n', ' ', '$', '#', '=',
            '|', '-', '+', ':', '(', ')', '[]', '~', '1', 'a', '"', '\\', '\r', '\t', '>', '//', '%', '&', '*', '?', ' ', 'é', ' ', '﻿'])).join('');
        }
      } catch {
        continue;
      }
      const k = Math.floor(rnd() * 3);
      for (let j = 0; j < k; j++) t = mutate(t);
      const b = outcome(ref, t);

      // Generic read straight on the binding: when Rust accepts, the data
      // is the reference's (and the reference accepts too). A refusal has no requirement:
      // the public API redoes it in JS, which gives the canonical error.
      let raw = null;
      try { raw = JSON.stringify(rawParse(t)); } catch { /* refused or deferred */ }
      if (raw !== null && (b.startsWith('ERR') || sortedJSON(JSON.parse(raw)) !== sortedJSON(JSON.parse(b)))) {
        fail('native', 'parseDocumentNative (binding) × reference', t, raw, b);
      }
      const a = outcome((x) => DION.parseDocumentNative(x), t);
      if (a !== b && !(a.startsWith('{') && b.startsWith('{') && sortedJSON(JSON.parse(a)) === sortedJSON(JSON.parse(b)))) {
        fail('native', 'DION.parseDocumentNative × reference', t, a, b);
      }

      // Validator: Rust's "valid" only if JS also accepts (DION.validate
      // redoes every other answer in JS).
      if (validateNative(t).valid && b.startsWith('ERR')) fail('native', 'validateNative × reference', t, 'valid=true', b);

      // Columnar table (DION.parseTable uses Rust): same result as JS.
      if (/^\s*@Table\[/.test(t)) {
        const c = outcome((x) => DION.parseTable(x), t);
        const d = outcome((x) => refColumnar(x), t);
        if (c.startsWith('ERR') || d.startsWith('ERR')) {
          if (c.split(' ')[1] !== d.split(' ')[1]) fail('native', 'parseTable × reference (error)', t, c, d);
        } else if (c !== d) fail('native', 'parseTable × reference', t, c, d);
      }
      done++;
    }
    return `${done} documents`;
  },
};

const names = ONLY ? [ONLY] : Object.keys(TARGETS);
for (const name of names) if (!TARGETS[name]) throw new Error(`unknown target: ${name} (${Object.keys(TARGETS).join(', ')})`);
console.log(`fuzz: seed ${SEED}, ${N} per target`);
for (const name of names) {
  const t0 = Date.now();
  const summary = TARGETS[name](N);
  console.log(`  ${name}: ${summary}, no divergence (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
}
