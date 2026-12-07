'use strict';

/**
 * DION — conformance suite
 *
 * Tests the parser against the fixtures in conformance/:
 *  - valid/   → must parse without errors
 *  - invalid/ → must throw a typed error
 *
 * Uses node:test (built in, no dependencies).
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { parseDocument } = require('../src/index');
const { DionSyntaxError, DionTypeError, DionLimitError } = require('../src/core/errors');

const ROOT = path.resolve(__dirname, '..');

// ── Utility ──────────────────────────────────────────────

function readFixtures(dir) {
  const fullDir = path.join(ROOT, 'conformance', dir);
  if (!fs.existsSync(fullDir)) return [];
  return fs.readdirSync(fullDir)
    .filter(f => f.endsWith('.dion'))
    .map(f => ({ name: f, content: fs.readFileSync(path.join(fullDir, f), 'utf8') }));
}

// ── Valid cases ────────────────────────────────────────────

describe('Conformance — valid/', () => {
  const fixtures = readFixtures('valid');

  if (fixtures.length === 0) {
    test('(no valid fixture found)', () => {
      assert.ok(true);
    });
  }

  for (const { name, content } of fixtures) {
    test(`valid/${name}`, () => {
      const doc = parseDocument(content);
      assert.ok(doc, 'parse must return a document');
      assert.ok(typeof doc.data === 'object', 'doc.data must be an object');
      assert.ok(typeof doc.metadata === 'object', 'doc.metadata must be an object');
    });
  }
});

// ── Invalid cases ─────────────────────────────────────────

describe('Conformance — invalid/', () => {
  const fixtures = readFixtures('invalid');

  if (fixtures.length === 0) {
    test('(no invalid fixture found)', () => {
      assert.ok(true);
    });
  }

  for (const { name, content } of fixtures) {
    test(`invalid/${name} must throw an error`, () => {
      assert.throws(
        () => parseDocument(content),
        (err) => {
          const isDionError = err instanceof DionSyntaxError ||
                              err instanceof DionTypeError ||
                              err instanceof DionLimitError;
          assert.ok(isDionError, `The error must be a DionError, but was: ${err.constructor.name}: ${err.message}`);
          assert.ok(err.code, 'The error must have a code');
          return true;
        }
      );
    });
  }
});

// ── Basic property tests ───────────────────────────

describe('Propriedades do Parser', () => {

  test('parse returns metadata and data separately', () => {
    const doc = parseDocument(`
@Struct[config]
  $host = localhost
  #port = 5432
`);
    assert.ok(doc.metadata !== undefined);
    assert.ok(doc.data !== undefined);
    assert.equal(doc.data.config.host, 'localhost');
    assert.equal(doc.data.config.port, 5432);
  });

  test('Boolean 1 = true, 0 = false', () => {
    const doc = parseDocument(`
@Struct[flags]
  ?active = 1
  ?deleted = 0
`);
    assert.equal(doc.data.flags.active, true);
    assert.equal(doc.data.flags.deleted, false);
  });

  test('Invalid boolean throws DionTypeError', () => {
    assert.throws(
      () => parseDocument('@Struct[t]\n  ?active = true\n'),
      DionTypeError
    );
  });

  test('Number NaN throws DionTypeError', () => {
    assert.throws(
      () => parseDocument('@Struct[t]\n  #val = NaN\n'),
      DionTypeError
    );
  });

  test('Number Infinity throws DionTypeError', () => {
    assert.throws(
      () => parseDocument('@Struct[t]\n  #val = Infinity\n'),
      DionTypeError
    );
  });

  test('DateTime without a timezone throws DionTypeError', () => {
    assert.throws(
      () => parseDocument('@Struct[t]\n  *dt = 2026-07-29T23:42:00\n'),
      DionTypeError
    );
  });

  test('Invalid escape throws DionTypeError', () => {
    assert.throws(
      () => parseDocument('@Struct[t]\n  $val = text \\z invalid\n'),
      DionTypeError
    );
  });

  test('Prototype pollution throws DionLimitError', () => {
    assert.throws(
      () => parseDocument('@Struct[t]\n  $__proto__ = attack\n'),
      DionLimitError
    );
  });

  test('A forbidden block name or @Stream column throws PROTOTYPE_POLLUTION', async () => {
    const DION = require('../src');
    for (const text of [
      '@Struct[__proto__]\n$a = 1\n', '@Table[constructor] #a\n1\n', '@Table[__proto__] #a | $b\n1 | x\n',
      '@Blob[prototype]\n> x\n', '@Stream[__proto__] #a\n1\n',
    ]) {
      assert.throws(() => parseDocument(text), (err) => err.code === 'PROTOTYPE_POLLUTION' && err.line === 1, text);
    }
    assert.throws(() => DION.parseTable('@Table[constructor] #a\n1\n'), (err) => err.code === 'PROTOTYPE_POLLUTION');
    const stream = DION.createStreamParser();
    const error = require('events').once(stream, 'error');
    stream.write('@Stream[s] #__proto__\n1 |\n');
    assert.equal((await error)[0].code, 'PROTOTYPE_POLLUTION');
  });

  test('Parsed objects are plain, like those from JSON.parse', () => {
    const doc = parseDocument('@Struct[s]\n$a = 1\n+o:\n  %m = k:v\n+l[] #n\n  1\n@Table[t] #id\n1\n');
    for (const obj of [doc.data, doc.data.s, doc.data.s.o, doc.data.s.o.m, doc.data.s.l[0], doc.data.t[0]]) {
      assert.equal(Object.getPrototypeOf(obj), Object.prototype);
    }
    assert.ok(doc.data.s.hasOwnProperty('a'));
    // `toString` is a key like any other: it stays on the object itself.
    assert.equal(parseDocument('@Struct[s]\n$toString = x\n').data.s.toString, 'x');
  });

  test('Null representado por ~', () => {
    const doc = parseDocument('@Struct[t]\n  $val = ~\n  #num = ~\n');
    assert.equal(doc.data.t.val, null);
    assert.equal(doc.data.t.num, null);
  });

  test('A table with a schema produces named objects', () => {
    const doc = parseDocument(`@Table[users] $name | #age\nMaria | 28\nJoão | 35\n`);
    assert.ok(Array.isArray(doc.data.users));
    assert.equal(doc.data.users.length, 2);
    assert.equal(doc.data.users[0].name, 'Maria');
    assert.equal(doc.data.users[0].age, 28);
  });

  test('Blob produces a string with line breaks', () => {
    const doc = parseDocument(`@Blob[text]\n> Line 1\n> Line 2\n`);
    assert.equal(doc.data.text, 'Line 1\nLine 2');
  });

  test('Set deduplicates keeping the first occurrence', () => {
    const doc = parseDocument('@Struct[s]\n  &tags = [a, b, a, c, b]\n');
    const tags = doc.data.s.tags;
    assert.deepEqual(tags, ['a', 'b', 'c']);
  });

  test('DateTime with a UTC timezone is valid', () => {
    const doc = parseDocument('@Struct[t]\n  *dt = 2026-07-30T00:00:00Z\n');
    assert.ok(doc.data.t.dt.endsWith('Z'));
  });

  test('parseTable in columnar mode returns vectors without creating objects per row', () => {
    const { parseTable } = require('../src/index');
    const res = parseTable(`@Table[products] $name | #price | ?active\nNotebook | 4500.00 | 1\nMouse | 299.99 | 0\n`);
    assert.ok(res.products, 'must contain the products block');
    assert.deepEqual(res.products.columns, ['name', 'price', 'active']);
    assert.deepEqual(res.products.types, ['$', '#', '?']);
    assert.equal(res.products.length, 2);
    assert.deepEqual(res.products.data.name, ['Notebook', 'Mouse']);
    assert.deepEqual(res.products.data.price, [4500.00, 299.99]);
    assert.deepEqual(res.products.data.active, [true, false]);
  });
});

// ── Round-trip tests ──────────────────────────────────────

describe('Semantic round trip', () => {
  const { stringify } = require('../src/stringify/canonical-stringifier');

  test('parse(stringify(doc)) is semantically equivalent', () => {
    const original = {
      metadata: {},
      data: {
        config: {
          host: 'localhost',
          port: 5432,
          enabled: true,
        }
      }
    };

    const text = stringify(original);
    const reparsed = parseDocument(text);

    assert.equal(reparsed.data.config.host, 'localhost');
    assert.equal(reparsed.data.config.port, 5432);
    assert.equal(reparsed.data.config.enabled, true);
  });

  test('stringify(parse(text)) produces a stable canonical form', () => {
    const text1 = `@Struct[cfg]\n  $host = localhost\n  #port = 5432\n`;
    const text2 = `@Struct[cfg]\n  $host = localhost\n  #port = 5432\n\n`; // extra whitespace

    const canonical1 = stringify(parseDocument(text1));
    const canonical2 = stringify(parseDocument(text2));

    assert.equal(canonical1, canonical2, 'The canonical form must be identical regardless of extra whitespace');
  });
});

// ── DXB tests ──────────────────────────────────────────────

describe('DXB v1', () => {
  const { encodeTable } = require('../src/dxb/encoder');
  const { decodeTable } = require('../src/dxb/decoder');
  const { DxbDecodeError } = require('../src/core/errors');

  const sampleRows = [
    { name: 'Maria', age: 28, active: true },
    { name: 'João', age: 35, active: false },
    { name: 'Ana', age: null, active: true },
  ];

  test('encode → decode round trip with column names', () => {
    const buf = encodeTable(sampleRows);
    const result = decodeTable(buf);

    assert.deepEqual(result.columns, ['name', 'age', 'active']);
    assert.equal(result.rows.length, 3);
    assert.equal(result.rows[0].name, 'Maria');
    assert.equal(result.rows[0].age, 28);
    assert.equal(result.rows[0].active, true);
    assert.equal(result.rows[2].age, null);
  });

  test('wrong magic bytes throw DxbDecodeError', () => {
    const buf = Buffer.from('XXXX\x01\x00\x00\x00');
    assert.throws(() => decodeTable(buf), DxbDecodeError);
  });

  test('truncated buffer throws DxbDecodeError', () => {
    const buf = Buffer.from('DXB1\x01\x00'); // only 6 bytes, the header is 26
    assert.throws(() => decodeTable(buf), DxbDecodeError);
  });
});

describe('CRLF line breaks', () => {
  const { parse: parseReference } = require('../src/parser/parser');

  test('an empty cell at the end of the line is null with CRLF, same as LF', () => {
    for (const nl of ['\n', '\r\n']) {
      const doc = parseReference(`@Table[t] #a | #b | $c${nl}1 | 2 | ${nl}3 | | x${nl}`);
      assert.equal(doc.data.t[0].c, null, `nl=${JSON.stringify(nl)}`);
      assert.equal(doc.data.t[1].b, null, `nl=${JSON.stringify(nl)}`);
    }
  });

  test('a blob with CRLF does not carry \r into the content', () => {
    const doc = parseReference('@Blob[b]\r\n> one\r\n> two\r\n');
    assert.equal(doc.data.b, 'one\ntwo');
  });
});

describe('stringify: round trip and silent data loss', () => {
  const DION = require('../src/index');
  const { parse: parseReference } = require('../src/parser/parser');
  const plain = (v) => JSON.parse(JSON.stringify(v));

  test('DateTime in @Table comes back the same (it used to go out in quotes and fail to parse)', () => {
    const data = { t: [{ id: 1, when: '2025-08-19T00:00:00Z' }, { id: 2, when: '2026-01-02T10:30:00-03:00' }] };
    const text = DION.stringify({ metadata: {}, data });
    assert.doesNotMatch(text, /"2025/);
    assert.deepEqual(plain(parseReference(text).data), data);
  });

  test('object inside a list item: nested header or "- " items (it used to become "[object Object]")', () => {
    // Same shape in every item: nested header (decision 3.7).
    let data = { t: [{ a: 1, b: { x: 1 } }] };
    let text = DION.stringify({ metadata: {}, data });
    assert.match(text, /^@Table\[t\] #a \| \+b\(#x\)\n1 \| 1\n/);
    assert.deepEqual(plain(parseReference(text).data), data);
    // Different shapes: "- " items (decision 3.6).
    data = { t: [{ a: 1, b: { x: 1 } }, { a: 2, b: null }] };
    text = DION.stringify({ metadata: {}, data });
    assert.match(text, /^@Struct\[t\]\n {2}- #a = 1\n/);
    assert.deepEqual(plain(parseReference(text).data), data);
  });

  test('an array of objects in a struct becomes a +k[] list (decision 3.2)', () => {
    const data = { s: { items: [{ x: 1 }, { x: 2 }] } };
    const text = DION.stringify({ metadata: {}, data });
    assert.match(text, /^ {2}\+items\[\] #x\n {4}1\n {4}2\n/m);
    assert.deepEqual(plain(parseReference(text).data), data);
  });

  test('a list that does not fit in a table goes out with "- " items (decision 3.6)', () => {
    for (const l of [[{ a: 1 }, { a: 'x' }], [{ a: 1 }, { b: 1 }]]) {
      const data = { s: { l } };
      const text = DION.stringify({ metadata: {}, data });
      assert.match(text, /^ {2}\+l:\n {4}- /m);
      assert.deepEqual(plain(parseReference(text).data), data);
    }
    assert.throws(() => DION.stringify({ metadata: {}, data: { s: { l: [{ a: 1 }, 'x'] } } }), /mixes objects/);
  });

  test('empty text and a special 1st cell in @Table come back the same', () => {
    const data = { t: [{ a: '', b: 1 }, { a: '$5', b: 2 }, { a: '--x', b: 3 }, { a: '@y', b: 4 }] };
    for (const profile of ['canonical', 'llm']) {
      assert.deepEqual(plain(parseReference(DION.stringify({ metadata: {}, data }, { profile })).data), data, profile);
    }
  });
});

describe('stringify: profile llm', () => {
  const DION = require('../src/index');
  const { parse: parseReference } = require('../src/parser/parser');
  const plain = (v) => JSON.parse(JSON.stringify(v));

  test('table with "|" without spaces and the same parse result', () => {
    const data = { t: [{ id: 1, name: 'a b', ok: true, q: '2025-01-01T00:00:00Z', v: null }] };
    const text = DION.stringify({ metadata: {}, data }, { profile: 'llm' });
    assert.match(text, /^@Table\[t\] #id\|\$name\|\?ok\|\*q\|\$v\n1\|a b\|1\|2025-01-01T00:00:00Z\|~\n$/);
    assert.deepEqual(plain(parseReference(text).data), data);
  });

  test('the canonical form (default) does not change', () => {
    const text = DION.stringify({ metadata: {}, data: { t: [{ a: 1, b: 2 }] } });
    assert.match(text, /#a \| #b\n1 \| 2\n/);
  });

  test('an invalid profile is refused', () => {
    assert.throws(() => DION.stringify({ metadata: {}, data: {} }, { profile: 'x' }), /invalid profile/);
  });
});

// ── API: side effects and position of limit errors ─────

describe('API', () => {
  test('require does not define global.DION', () => {
    assert.equal(globalThis.DION, undefined);
  });

  test('PROTOTYPE_POLLUTION carries line and column', () => {
    assert.throws(
      () => parseDocument('@Struct[a]\n  #ok = 1\n  $__proto__ = x\n'),
      (err) => {
        assert.ok(err instanceof DionLimitError);
        assert.equal(err.code, 'PROTOTYPE_POLLUTION');
        assert.equal(err.line, 3);
        assert.equal(typeof err.column, 'number');
        assert.equal(err.toJSON().line, 3);
        return true;
      });
  });
});

describe('lone CR at the start of a line', () => {
  // Before, the lexer advanced neither the position nor the line: an infinite loop.
  // A lone CR at the end of the text ends an empty line; in the middle of the
  // text it is line content.
  test('terminates, and a CR at the end of the text is an empty line', () => {
    const CR = String.fromCharCode(13);
    const NL = String.fromCharCode(10);
    const docs = [CR, '  ' + CR, CR + 'x' + NL, '@Struct[s]' + NL + CR + '$a = 1' + NL,
      '@Struct[s]' + NL + '- ' + CR + 'k = v' + NL, '@Struct[s]' + NL + '$a = 1' + NL + CR];
    for (const text of docs) {
      try { parseDocument(text); } catch (err) { assert.ok(err.code, String(err)); }
    }
    assert.deepEqual(JSON.parse(JSON.stringify(parseDocument('@Struct[s]' + NL + '$a = 1' + NL + '  ' + CR))),
      { metadata: {}, data: { s: { a: '1' } } });
  });
});

describe('lines that used to be dropped without warning become errors with a position', () => {
  const NL = String.fromCharCode(10);
  const TAB = String.fromCharCode(9);
  const CR = String.fromCharCode(13);
  const cases = [
    // [description, lines, code, line]
    ['TAB in column 1 in @Struct', ['@Struct[s]', TAB + '$a = 1', '$b = 2'], 'TAB_IN_INDENT', 2],
    ['line with only a TAB in @Struct', ['@Struct[s]', '$a = 1', TAB, '$b = 2'], 'TAB_IN_INDENT', 3],
    ['lone CR before the field', ['@Struct[s]', CR + '$a = 1'], 'UNKNOWN_SYMBOL', 2],
    ['non-breaking space before the field', ['@Struct[s]', String.fromCharCode(0xA0) + '$a = 1'], 'UNKNOWN_SYMBOL', 2],
    ['"-x" in @Struct', ['@Struct[s]', '-x = 1'], 'UNKNOWN_SYMBOL', 2],
    ['"/x" in @Struct', ['@Struct[s]', '/ note', '$a = 1'], 'UNKNOWN_SYMBOL', 2],
    ['"> text" in @Struct', ['@Struct[s]', '> text', '$a = 1'], 'UNKNOWN_SYMBOL', 2],
    ['TAB in @Route', ['@Route[r]', TAB + '$m = GET'], 'TAB_IN_INDENT', 2],
    ['BOM at the start', [String.fromCharCode(0xFEFF) + '@Struct[s]', '$a = 1'], 'CONTENT_OUTSIDE_BLOCK', 1],
    ['field before the 1st block', ['$a = 1', '@Struct[s]', '$b = 2'], 'CONTENT_OUTSIDE_BLOCK', 1],
    ['field after @POST /x', ['@POST /x', '$a = 1'], 'CONTENT_OUTSIDE_BLOCK', 2],
    ['"--" outside a block', ['--', '@Struct[s]'], 'CLOSE_WITHOUT_BLOCK', 1],
    ['line without ">" in @Blob', ['@Blob[b]', '> a', 'loose', '> c'], 'UNKNOWN_SYMBOL', 3],
    ['assignment in the middle of a @Table', ['@Table[t] #a', '1', '$x = 1', '2'], 'INVALID_LIST_ROW', 3],
    ['"--" in the middle of a @Stream', ['@Stream[s] #a', '1', '--', '2'], 'INVALID_LIST_ROW', 3],
  ];
  for (const [name, lines, code, line] of cases) {
    test(name, () => {
      assert.throws(() => parseDocument(lines.join(NL) + NL), (err) => {
        assert.equal(err.code, code, err.message);
        assert.equal(err.line, line);
        assert.equal(typeof err.column, 'number');
        return true;
      });
    });
  }

  test('comments, empty lines and one-line blocks are still accepted', () => {
    const text = ['// top', '', '@POST /x', '@Encrypt[AES-256-GCM]', '@Struct[s]', '  $a = 1', '@Table[t] #a', '1',
      '@Blob[b]', '> x', '// end', ''].join(NL);
    const doc = parseDocument(text);
    assert.deepEqual(JSON.parse(JSON.stringify(doc.data)), { s: { a: '1' }, t: [{ a: 1 }], b: 'x' });
  });

  test('a TAB in the 1st cell of a @Table is still a cell', () => {
    const doc = parseDocument('@Table[t] $a' + NL + TAB + 'x' + NL);
    assert.equal(doc.data.t.length, 1);
  });
});

test('numbers: only the decimal form of the spec, and only the strict mode', () => {
  const DION = require('../src');
  for (const raw of ['0x10', '0b10', '0o10', '.5', '5.']) {
    assert.throws(() => DION.parse(`@Struct[a]\n#n = ${raw}`), { code: 'INVALID_NUMBER' }, raw);
  }
  assert.equal(DION.parse('@Struct[a]\n#n = 1e+10').data.a.n, 1e10);
  assert.throws(() => DION.parse('@Struct[a]\n#n = 1', { mode: 'lossless' }), TypeError);
});

test('limits: undefined keeps the default, NaN is refused, and depth, fields and blob bytes are enforced', () => {
  const DION = require('../src');
  assert.equal(DION.parse('@Table[t] #a\n1\n2\n', { limits: { maxTableRows: undefined } }).data.t.length, 2);
  assert.throws(() => DION.parse('@Table[t] #a\n1\n', { limits: { maxTableRows: NaN } }), TypeError);
  const deep = (n) => '@Struct[s]\n' + Array.from({ length: n }, (_, i) => ' '.repeat(i) + '+a:').join('\n') + '\n' + ' '.repeat(n) + '$x = 1\n';
  assert.ok(DION.parse(deep(64)));
  assert.throws(() => DION.parse(deep(65)), { code: 'LIMIT_DEPTH' });
  assert.throws(() => DION.parse(deep(3), { limits: { maxDepth: 2 } }), { code: 'LIMIT_DEPTH' });
  assert.throws(() => DION.parse('@Struct[s]\n+a:\n--\n+b:\n--\n', { limits: { maxFields: 1 } }), { code: 'LIMIT_FIELDS' });
  assert.throws(() => DION.parse('@Blob[b]\n> aa\n> bb\n', { limits: { maxBlobBytes: 4 } }), { code: 'LIMIT_BLOB_BYTES' });
});

test('unclosed "[" in @Sign, @Table and @Stream is a syntax error, and parseTable refuses invalid rows', () => {
  const DION = require('../src');
  assert.throws(() => DION.parse('@Sign[HMAC-SHA256 abcdef\n@Struct[s]\n  $a = 1\n'), { code: 'UNEXPECTED_DIRECTIVE' });
  assert.throws(() => DION.parse('@Table[users $id | $name\n1 | Ana\n'), { code: 'UNEXPECTED_DIRECTIVE' });
  assert.throws(() => DION.parse('@Stream[events $msg\nhi\n'), { code: 'UNEXPECTED_DIRECTIVE' });
  assert.throws(() => DION.parseTable('@Table[items] $label | #val\nok | 1\n-- | 2\n'), { code: 'INVALID_LIST_ROW' });
  assert.throws(() => DION.parseTable('@Table[items] $label | #val\nok | 1\n$x = 1 | 2\n'), { code: 'INVALID_LIST_ROW' });
});
