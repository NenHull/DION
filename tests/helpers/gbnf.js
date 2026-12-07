'use strict';

/**
 * Minimal GBNF interpreter (the subset src/grammar/gbnf.js
 * writes), to test the grammar without llama.cpp:
 *   - accepts(grammar, text): does the whole text match `root`?
 *   - sample(grammar, rnd): samples a text the grammar accepts.
 *
 * Syntax covered (llama.cpp's): `name ::= expr` per line, `#` comment,
 * "literal" with \n \" \\ \xHH, [class] and [^class] with ranges and escapes,
 * ( ), |, *, +, ?, {m}, {m,}, {m,n}.
 */

function parseGrammar(src) {
  const rules = new Map();
  for (const rawLine of src.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([A-Za-z0-9-]+)\s*::=\s*(.*)$/.exec(line);
    if (!m) throw new Error(`invalid GBNF line: ${line}`);
    const p = { s: m[2], i: 0 };
    const expr = parseAlt(p);
    skipWs(p);
    if (p.i < p.s.length && p.s[p.i] !== '#') throw new Error(`sobra em ${m[1]}: ${p.s.slice(p.i)}`);
    rules.set(m[1], expr);
  }
  for (const [, e] of rules) checkRefs(e, rules);
  return rules;
}

function checkRefs(e, rules) {
  if (e.t === 'ref' && !rules.has(e.name)) throw new Error(`regra inexistente: ${e.name}`);
  for (const k of ['items', 'alts']) if (e[k]) e[k].forEach((x) => checkRefs(x, rules));
  if (e.e) checkRefs(e.e, rules);
}

function skipWs(p) { while (p.i < p.s.length && /\s/.test(p.s[p.i])) p.i++; }

function parseAlt(p) {
  const alts = [parseSeq(p)];
  skipWs(p);
  while (p.s[p.i] === '|') { p.i++; alts.push(parseSeq(p)); skipWs(p); }
  return alts.length === 1 ? alts[0] : { t: 'alt', alts };
}

function parseSeq(p) {
  const items = [];
  for (;;) {
    skipWs(p);
    const c = p.s[p.i];
    if (c === undefined || c === '|' || c === ')' || c === '#') break;
    items.push(parsePostfix(p));
  }
  return { t: 'seq', items };
}

function readChar(p) {
  let c = p.s[p.i++];
  if (c !== '\\') return c;
  c = p.s[p.i++];
  if (c === 'n') return '\n';
  if (c === 'r') return '\r';
  if (c === 't') return '\t';
  if (c === 'x') { const h = p.s.substr(p.i, 2); p.i += 2; return String.fromCharCode(parseInt(h, 16)); }
  return c; // \\ \" \[ \] …
}

function parseAtom(p) {
  const c = p.s[p.i];
  if (c === '"') {
    p.i++;
    let v = '';
    while (p.s[p.i] !== '"') { if (p.i >= p.s.length) throw new Error('unterminated literal'); v += readChar(p); }
    p.i++;
    return { t: 'lit', v };
  }
  if (c === '[') {
    p.i++;
    const neg = p.s[p.i] === '^';
    if (neg) p.i++;
    const ranges = [];
    while (p.s[p.i] !== ']') {
      const a = readChar(p);
      if (p.s[p.i] === '-' && p.s[p.i + 1] !== ']') { p.i++; ranges.push([a, readChar(p)]); } else ranges.push([a, a]);
    }
    p.i++;
    return { t: 'cls', neg, ranges };
  }
  if (c === '(') {
    p.i++;
    const e = parseAlt(p);
    skipWs(p);
    if (p.s[p.i++] !== ')') throw new Error('missing )');
    return e;
  }
  const m = /^[A-Za-z0-9-]+/.exec(p.s.slice(p.i));
  if (!m) throw new Error(`invalid atom at: ${p.s.slice(p.i)}`);
  p.i += m[0].length;
  return { t: 'ref', name: m[0] };
}

function parsePostfix(p) {
  let e = parseAtom(p);
  for (;;) {
    const c = p.s[p.i];
    if (c === '*') { p.i++; e = { t: 'rep', e, min: 0, max: Infinity }; }
    else if (c === '+') { p.i++; e = { t: 'rep', e, min: 1, max: Infinity }; }
    else if (c === '?') { p.i++; e = { t: 'rep', e, min: 0, max: 1 }; }
    else if (c === '{') {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(p.s.slice(p.i));
      p.i += m[0].length;
      const min = Number(m[1]);
      const max = m[2] === undefined ? min : m[3] === '' ? Infinity : Number(m[3]);
      e = { t: 'rep', e, min, max };
    } else break;
  }
  return e;
}

const inClass = (e, ch) => e.ranges.some(([a, b]) => ch >= a && ch <= b) !== e.neg;

/** Set of possible end positions matching `e` from `pos`. */
function ends(rules, e, text, pos, memo) {
  switch (e.t) {
    case 'lit': return text.startsWith(e.v, pos) ? new Set([pos + e.v.length]) : new Set();
    case 'cls': {
      const cp = text.codePointAt(pos);
      if (cp === undefined) return new Set();
      const ch = String.fromCodePoint(cp);
      return inClass(e, ch) ? new Set([pos + ch.length]) : new Set();
    }
    case 'ref': {
      const key = `${e.name}@${pos}`;
      if (memo.has(key)) return memo.get(key);
      memo.set(key, new Set());
      const r = ends(rules, rules.get(e.name), text, pos, memo);
      memo.set(key, r);
      return r;
    }
    case 'seq': {
      let cur = new Set([pos]);
      for (const it of e.items) {
        const next = new Set();
        for (const p of cur) for (const q of ends(rules, it, text, p, memo)) next.add(q);
        cur = next;
        if (cur.size === 0) break;
      }
      return cur;
    }
    case 'alt': {
      const out = new Set();
      for (const a of e.alts) for (const q of ends(rules, a, text, pos, memo)) out.add(q);
      return out;
    }
    case 'rep': {
      const out = new Set();
      let frontier = new Set([pos]);
      const seen = new Set();
      for (let n = 0; n <= e.max && frontier.size; n++) {
        if (n >= e.min) for (const p of frontier) out.add(p);
        const next = new Set();
        for (const p of frontier) {
          for (const q of ends(rules, e.e, text, p, memo)) if (q !== p && !seen.has(`${n}:${q}`)) { seen.add(`${n}:${q}`); next.add(q); }
        }
        frontier = next;
      }
      return out;
    }
    default: throw new Error(e.t);
  }
}

function accepts(grammar, text) {
  const rules = typeof grammar === 'string' ? parseGrammar(grammar) : grammar;
  return ends(rules, rules.get('root'), text, 0, new Map()).has(text.length);
}

// Characters sampled for classes: the dangerous ones for DION and some common ones.
const POOL = [...'abcxyzABZ019 -_.,:;|\\"[]~$#?*%&+>@/=\'()!çã€🎉\t'];

function sample(grammar, rnd, opts = {}) {
  const rules = typeof grammar === 'string' ? parseGrammar(grammar) : grammar;
  const maxRep = opts.maxRep ?? 4;
  const gen = (e, depth) => {
    switch (e.t) {
      case 'lit': return e.v;
      case 'cls': {
        const ok = POOL.filter((ch) => inClass(e, ch));
        if (ok.length === 0) { // a class with only ranges outside the pool (e.g. [0-9] is in the pool; safety)
          const [a] = e.ranges[0];
          return a;
        }
        return ok[Math.floor(rnd() * ok.length)];
      }
      case 'ref': return gen(rules.get(e.name), depth + 1);
      case 'seq': return e.items.map((x) => gen(x, depth)).join('');
      case 'alt': return gen(e.alts[Math.floor(rnd() * e.alts.length)], depth);
      case 'rep': {
        const max = Math.min(e.max, e.min + maxRep);
        const n = e.min + Math.floor(rnd() * (max - e.min + 1));
        let s = '';
        for (let i = 0; i < n; i++) s += gen(e.e, depth);
        return s;
      }
      default: throw new Error(e.t);
    }
  };
  return gen(rules.get('root'), 0);
}

module.exports = { parseGrammar, accepts, sample };
