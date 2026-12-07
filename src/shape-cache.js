'use strict';

/**
 * DION — parsers specialized per shape ("shape cache").
 *
 * Pieces borrowed from other projects:
 * - turbo-json-parse / jitson (mafintosh): generate a parser for a stable data
 *   shape, and only specialize after observing that it repeats;
 * - msgpackr (records/structures): reuse the structure of the objects across
 *   messages and build the objects with generated code;
 * - simdjson: values on a flat "tape" + string offsets in a separate buffer;
 * - VM inline caches (V8, Self): keep a few shapes already seen, test
 *   the most recent first and fall back to the generic path when the shape changes;
 * - N-API interop: one call per document, writing into buffers JS
 *   allocates once and reuses.
 *
 * How it works: in a normal reference parse, we observe each
 * @Struct/@Route value (Parser#_castAssignment) and record where it sits in the text
 * and in the result. Everything that is not a value — keys, symbols, indentation,
 * comments, line breaks — forms the "skeleton". When the same
 * skeleton shows up a second time, we specialize:
 *   1. check, piece by piece, that the new text's skeleton is identical;
 *   2. extract each value with the SAME rule as the lexer (skips one space after "=",
 *      reads to the end of the line, drops the \r of CRLF, applies maxLineLength);
 *   3. convert each value with the SAME castAssignment() as the reference parser
 *      (in native mode, Rust converts only trivial cases with an identical
 *      result and marks the rest for castAssignment);
 *   4. return the document with generated code of a fixed shape.
 *
 * Correct by construction: if every byte outside the values is identical to that of
 * the learned document, the lexer would produce the same tokens (only the values
 * change) and the parser would build the same structure. Any difference, conversion
 * error or exceeded limit returns MISS, and the caller uses the reference
 * parser — which gives the result or the canonical error.
 *
 * Modes (chosen at load time, like the rest of the API):
 * - native (addon with matchShapes): scanning in Rust;
 * - JS: scanning in JS.
 * In both, plain objects, like the reference parser and JSON.parse.
 */

const { Parser, isListItem, untypedAssignment } = require('./parser/parser');
const { castAssignment } = require('./parser/value-parser');
const { TokenType } = require('./core/token');
const { DEFAULT_LIMITS } = require('./core/limits');
const { getNativeBinding } = require('./native');

const MISS = Symbol('dion.shape.miss');

/** Only documents made of these tokens are specialized. */
const LEARNABLE_TOKENS = new Set([
  TokenType.DIRECTIVE_STRUCT, TokenType.DIRECTIVE_ROUTE, TokenType.DIRECTIVE_ENCRYPT,
  TokenType.ASSIGNMENT, TokenType.OBJECT_OPEN, TokenType.CLOSE_MARKER,
  TokenType.COMMENT, TokenType.EOF,
]);

/**
 * Token the skeleton describes. Besides those in LEARNABLE_TOKENS, the
 * `field=value` line without a symbol (llm profile): the lexer reads it as TABLE_ROW, and the
 * parser as an assignment with an inferred type (inferUntyped). The name and the
 * first "=" stay in the skeleton; the value, after it, does not change the line's
 * type. Not in native mode: Rust only knows the symbols of the text.
 */
function learnableToken(t) {
  if (LEARNABLE_TOKENS.has(t.type)) return true;
  return !NATIVE && t.type === TokenType.TABLE_ROW && !isListItem(t) && untypedAssignment(t) !== null;
}

const MAX_COMPILED = 8;          // specialized shapes kept (polymorphic)
const MAX_SEEN = 256;            // observed skeletons waiting to repeat
const MAX_SLOTS = 4096;          // larger documents are not specialized
const COMPILE_AFTER = 2;         // specializes on the 2nd occurrence of the same skeleton

// Value types written by Rust (native/crates/dion-core/src/shape.rs).
const KIND_NUMBER = 0;
const KIND_BOOL = 1;
const KIND_TEXT = 3;
const KIND_SLOW = 4;

const binding = getNativeBinding();
const NATIVE = Boolean(binding && binding.matchShapes && binding.registerShape);

/** Snap used only on castAssignment error paths (which become MISS). */
const DUMMY_SNAP = Object.freeze({ line: 0, column: 0, offset: 0, length: 0 });

/** Marker for "value k goes here" inside the observed result. */
class Slot {
  constructor(index) { this.index = index; }
}

const compiled = [];             // [{ id?, run?, build?, slots }] — most recent first
const seen = new Map();          // skeleton key -> count

// Buffers reused across calls in native mode.
let kinds = new Uint8Array(64);
let nums = new Float64Array(64);
let offs = new Uint32Array(128);
let ids = new Uint32Array(0);

function refreshIds() {
  ids = Uint32Array.from(compiled, (c) => c.id);
}

// ── Execution ─────────────────────────────────────────────────

/**
 * Tries the specialized parsers. Returns the document or MISS.
 * @param {string} text
 */
function tryCompiled(text) {
  if (compiled.length === 0) return MISS;
  // Document size limit (the lexer checks it before anything else).
  if (text.length * 3 > DEFAULT_LIMITS.maxDocumentBytes
      && Buffer.byteLength(text, 'utf8') > DEFAULT_LIMITS.maxDocumentBytes) return MISS;
  return NATIVE ? tryNative(text) : tryJs(text);
}

function tryNative(text) {
  const i = binding.matchShapes(text, ids, kinds, nums, offs);
  if (i < 0) return MISS;
  let doc;
  try {
    doc = compiled[i].build(text, kinds, nums, offs);
  } catch {
    return MISS; // invalid value: the reference parser produces the canonical error
  }
  promote(i);
  return doc;
}

function tryJs(text) {
  for (let i = 0; i < compiled.length; i++) {
    let doc;
    try {
      doc = compiled[i].run(text);
    } catch {
      return MISS;
    }
    if (doc !== MISS) {
      promote(i);
      return doc;
    }
  }
  return MISS;
}

/** Inline cache: the shape that just hit is tested first from now on. */
function promote(i) {
  if (i === 0) return;
  const [hit] = compiled.splice(i, 1);
  compiled.unshift(hit);
  if (NATIVE) refreshIds();
}

// ── Learning ──────────────────────────────────────────────

// "Megamorphic" backoff (like VM inline caches): if many documents
// in a row have shapes that never repeat, learning only costs (observing a
// document makes the parse ~60% slower) — we stop for a while and the
// caller uses the generic path. Only observed documents count: those
// the skeleton does not describe (`- ` items, @Sign...) are refused before, for
// free, and do not trigger the brake.
const MISS_STREAK_LIMIT = 32;
const COOLDOWN_DOCS = 512;
let missStreak = 0;
let cooldown = 0;

/** true when `new Function` is forbidden in this process: the cache does not learn. */
let codegenBlocked = false;

/** An observed document whose shape did not repeat (or was of no use). */
function countMiss() {
  if (++missStreak >= MISS_STREAK_LIMIT) { missStreak = 0; cooldown = COOLDOWN_DOCS; }
}

/** Is this document worth observing? (false during backoff) */
function shouldLearn() {
  if (codegenBlocked) return false;
  if (cooldown > 0) { cooldown--; return false; }
  return true;
}

/**
 * Reference parse that also observes the document's shape on the side.
 * Returns the same result (or throws the same error) as parse(text).
 * @param {string} text
 */
function parseAndLearn(text) {
  const parser = new Parser(text);
  // The Parser has already read the tokens. A document the skeleton does not describe (`- `
  // items, @Sign, @Model...): a plain parse, without observing. It does not count toward the
  // brake, which is for learnable shapes that do not repeat — otherwise a
  // stream of such documents would keep the cache from learning the others.
  if (!parser.tokens.every(learnableToken)) return parser.parse();
  const slots = [];
  parser._castAssignment = function observe(tok) {
    const value = castAssignment(tok.symbol, tok.rawValue, tok, this.limits);
    slots.push({ tok, value });
    return new Slot(slots.length - 1);
  };
  const doc = parser.parse();

  // The tokens have already been checked; what is left is the size (and, to be safe, what the
  // parse finds out: `- ` items swap tokens, @Sign becomes metadata).
  const learnable = slots.length <= MAX_SLOTS && !doc.metadata.sign && !parser.sawListItem;

  // The code is only generated when the shape actually repeats (it costs more than
  // the skeleton); before that, we only count skeleton occurrences.
  if (learnable) remember(text, slots, () => buildPlan(doc, slots));
  // A document observed for nothing (too large) counts as a failure for the brake.
  else countMiss();
  fill(doc, slots);
  return doc;
}

/** Assembly plan of the result from the observed tree (with Slots). */
function buildPlan(doc, slots) {
  const used = new Set();
  const { emit, code, functions } = emitter(used, slots.length > SPLIT_SLOTS);
  // `metadata`/`data` sit at depth 1; their blocks, at 2.
  const metadata = emit(doc.metadata, 1);
  const data = emit(doc.data, 1);
  return { code: functions() + code(), result: `{ metadata: ${metadata}, data: ${data} }`, used };
}

/** Replaces each Slot of the observed result with the real value. */
function fill(node, slots) {
  for (const key of Object.keys(node)) {
    const v = node[key];
    if (v instanceof Slot) node[key] = slots[v.index].value;
    else if (v !== null && typeof v === 'object') fill(v, slots); // object or list of objects (`- `)
  }
}

// Placeholders in the generated code, replaced once the code is complete. Keys
// and block names go in as JSON.stringify literals, which escape every control
// character, so these never occur inside them (`$v(0)` and `$args` did: a key
// with that text came out renamed from the 3rd read on).
const SLOT_OPEN = '\u0001';
const SLOT_CLOSE = '\u0002';
const ARGS = '\u0003';
const SLOT_RE = /\u0001(\d+)\u0002/g;
const ARGS_RE = /\u0003/g;

/**
 * Generates the code that rebuilds the result with the slot values.
 * `emit(node)` returns the object's expression; `code()`, the statements that
 * prepare it. The objects become literals; the forbidden keys (`__proto__`, which
 * in a literal would swap the prototype, `constructor`, `prototype`) never get
 * here, because the parser refuses them. Only indexes and keys (as JSON literals)
 * go into the code — never text from the document.
 */
function emitter(used, split) {
  let counter = 0;
  let code = '';
  let functions = '';
  function emit(node, depth = 0) {
    if (node instanceof Slot) { used.add(node.index); return `${SLOT_OPEN}${node.index}${SLOT_CLOSE}`; }
    if (node === null || typeof node !== 'object') return JSON.stringify(node);
    // Large document: each top-level block (@Struct, @Route) gets its own
    // function — a single generated function with thousands of values exceeds
    // V8's optimizer limit and runs in the interpreter.
    if (split && depth === 2) {
      const inner = emitter(used, false);
      const expr = inner.emit(node, depth);
      const name = `f${counter++}`;
      functions += `function ${name}(${ARGS}) {\n${inner.functions()}${inner.code()}return ${expr};\n}\n`;
      return `${name}(${ARGS})`;
    }
    const parts = Object.keys(node).map((k) => [JSON.stringify(k), emit(node[k], depth + 1)]);
    return `{ ${parts.map(([k, v]) => `${k}: ${v}`).join(', ')} }`;
  }
  return { emit, code: () => code, functions: () => functions };
}

/** Above this, top-level blocks get their own assembly functions. */
const SPLIT_SLOTS = 256;

/** Cuts the skeleton around each value, with the lexer's rule. */
function skeleton(text, slots) {
  const segments = [];
  const lines = [];
  let prevEnd = 0;
  for (const { tok } of slots) {
    const eq = text.indexOf('=', tok.offset);
    const segEnd = eq + 1;
    let q = segEnd;
    if (text.charCodeAt(q) === 32) q++;
    let e = text.indexOf('\n', q);
    if (e === -1) e = text.length;
    const valueEnd = e > q && text.charCodeAt(e - 1) === 13 ? e - 1 : e;
    // Line length as the lexer measures it: from the 1st non-space character to the '\n'.
    const lineStart = text.lastIndexOf('\n', segEnd - 1) + 1;
    let indentEnd = lineStart;
    while (text.charCodeAt(indentEnd) === 32) indentEnd++;
    segments.push(text.slice(prevEnd, segEnd));
    lines.push({ symbol: tok.symbol, limit: DEFAULT_LIMITS.maxLineLength - (segEnd - indentEnd) });
    prevEnd = valueEnd;
  }
  segments.push(text.slice(prevEnd));
  return { segments, lines };
}

function remember(text, slots, makePlan) {
  const { segments, lines } = skeleton(text, slots);
  const key = segments.join('\u0000') + '\u0001' + lines.map((l) => l.symbol).join('');
  const count = (seen.get(key) || 0) + 1;
  if (count < COMPILE_AFTER) {
    if (seen.size >= MAX_SEEN) seen.clear();
    seen.set(key, count);
    countMiss();
    return;
  }
  seen.delete(key);
  missStreak = 0;
  const p = makePlan();
  let entry;
  try {
    entry = NATIVE ? compileNative(segments, lines, p) : compileJs(segments, lines, p);
  } catch (e) {
    // Code generation forbidden (CSP, --disallow-code-generation-from-strings):
    // parse used to throw EvalError. Now the cache just stops learning.
    if (!(e instanceof EvalError)) throw e;
    codegenBlocked = true;
    return;
  }
  compiled.unshift(entry);
  if (compiled.length > MAX_COMPILED) {
    const evicted = compiled.pop();
    if (NATIVE) binding.releaseShape(evicted.id);
  }
  if (NATIVE) refreshIds();
}

// ── Native mode: Rust checks the skeleton, JS builds the objects ──

function compileNative(segments, lines, plan) {
  const count = lines.length;
  const ends = new Uint32Array(count + 1);
  let o = 0;
  segments.forEach((s, k) => { o += s.length; ends[k] = o; });
  const id = binding.registerShape(
    segments.join(''), ends, lines.map((l) => l.symbol).join(''),
    Int32Array.from(lines, (l) => l.limit),
  );
  if (kinds.length < count) {
    kinds = new Uint8Array(count);
    nums = new Float64Array(count);
    offs = new Uint32Array(2 * count);
  }

  // Value k: Rust has already converted the trivial cases; the rest goes through the
  // reference castAssignment (which may throw → MISS).
  const SYM = lines.map((l) => l.symbol);
  const slow = (t, O, k) => castAssignment(SYM[k], t.slice(O[2 * k], O[2 * k + 1]), DUMMY_SNAP, DEFAULT_LIMITS);
  const valueExpr = (k) => {
    const s = SYM[k];
    if (s === '#') return `(K[${k}] === ${KIND_NUMBER} ? N[${k}] : s(t, O, ${k}))`;
    if (s === '?') return `(K[${k}] === ${KIND_BOOL} ? N[${k}] === 1 : s(t, O, ${k}))`;
    if (s === '$') return `(K[${k}] === ${KIND_TEXT} ? t.slice(O[${2 * k}], O[${2 * k + 1}]) : s(t, O, ${k}))`;
    return `s(t, O, ${k})`;
  };
  // Values overwritten by a repeated key do not show up in the result, but the
  // reference parser converts them (and may throw): we validate them too.
  let checks = '';
  for (let k = 0; k < count; k++) {
    if (!plan.used.has(k)) checks += `if (K[${k}] === ${KIND_SLOW}) s(t, O, ${k});\n`;
  }
  const body = (checks + plan.code + `return ${plan.result};\n`)
    .replace(SLOT_RE, (_, k) => valueExpr(Number(k)))
    .replace(ARGS_RE, () => 't, K, N, O, s');
  let fn;
  try {
    // eslint-disable-next-line no-new-func
    fn = new Function('t', 'K', 'N', 'O', 's', body);
  } catch (e) {
    binding.releaseShape(id); // does not leave the shape registered in Rust
    throw e;
  }
  return { id, slots: count, build: (t, K, N, O) => fn(t, K, N, O, slow) };
}

// ── JS mode: scanning in JS ─────────────────────────────────

function compileJs(segments, lines, plan) {
  const count = lines.length;
  // Skeleton as UTF-16 codes + the end of each piece: comparing with
  // charCodeAt in a loop is ~40% faster than startsWith per piece.
  const pattern = new Uint16Array(segments.reduce((a, s) => a + s.length, 0));
  const ends = new Int32Array(count + 1);
  let o = 0;
  segments.forEach((s, k) => {
    for (let i = 0; i < s.length; i++) pattern[o++] = s.charCodeAt(i);
    ends[k] = o;
  });
  const SYM = lines.map((l) => l.symbol);
  const LIM = Int32Array.from(lines, (l) => l.limit);
  const values = new Array(count);
  const body = plan.code + `return ${plan.result};\n`;
  // eslint-disable-next-line no-new-func
  const build = new Function('v', body
    .replace(SLOT_RE, (_, k) => `v[${k}]`)
    .replace(ARGS_RE, () => 'v'));

  // Compact loop, the same for every shape: V8 optimizes it whatever
  // the document's size (code unrolled per value exceeded the
  // optimizer's limit and ran in the interpreter).
  const run = function run(t) {
    const n = t.length;
    let p = 0;
    let j = 0;
    for (let k = 0; k < count; k++) {
      const end = ends[k];
      if (p + (end - j) > n) return MISS;
      for (; j < end; j++, p++) if (t.charCodeAt(p) !== pattern[j]) return MISS;
      const q = t.charCodeAt(p) === 32 ? p + 1 : p;
      let e = q;
      while (e < n && t.charCodeAt(e) !== 10) e++;
      if (e - p > LIM[k]) return MISS;
      const ve = e > q && t.charCodeAt(e - 1) === 13 ? e - 1 : e;
      values[k] = castAssignment(SYM[k], t.slice(q, ve), DUMMY_SNAP, DEFAULT_LIMITS);
      p = ve;
    }
    const end = ends[count];
    if (n - p !== end - j) return MISS;
    for (; j < end; j++, p++) if (t.charCodeAt(p) !== pattern[j]) return MISS;
    return build(values);
  };
  return { slots: count, run };
}

/** For tests: forgets every learned shape. */
function resetShapeCache() {
  if (NATIVE) for (const c of compiled) binding.releaseShape(c.id);
  compiled.length = 0;
  seen.clear();
  missStreak = 0;
  cooldown = 0;
  if (NATIVE) refreshIds();
}

module.exports = { MISS, NATIVE, tryCompiled, shouldLearn, parseAndLearn, resetShapeCache };
