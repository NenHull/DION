'use strict';

/**
 * DION — Legacy behaviors (DION v1)
 *
 * The 15 cases of the DION v1 tests, adapted to the current names
 * (payload → data, route → metadata.route).
 *
 * - "preserved": current DION keeps the behavior. They must always pass.
 * - "lost": marked as `todo`.
 *   They run, but do not break the suite. When fixing an item, remove the `todo`.
 *   The design decision cases (3.x) describe the legacy
 *   behavior; if the decision is different, rewrite the test to match it.
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const DION = require('../src/index');
const { parseDocument, stringify } = DION;

const lines = (...ls) => ls.join('\n') + '\n';

// ── Preserved ─────────────────────────────────────────────

describe('Legacy — preserved', () => {
  test('Map (%) becomes a key → value object', () => {
    const { data } = parseDocument(lines(
      '@Struct[a]',
      '  %roles = admin:rw, user:r',
    ));
    assert.deepEqual({ ...data.a.roles }, { admin: 'rw', user: 'r' });
  });

  test('Set (&) removes repetitions', () => {
    const { data } = parseDocument(lines(
      '@Struct[a]',
      '  &tags = [a, b, a, c]',
    ));
    assert.deepEqual([...data.a.tags], ['a', 'b', 'c']);
  });

  test('escapes \\| and \\n in structs', () => {
    const { data } = parseDocument(lines(
      '@Struct[a]',
      String.raw`  $pipe = x \| y`,
      String.raw`  $wrapped = line 1\nline 2`,
    ));
    assert.equal(data.a.pipe, 'x | y');
    assert.equal(data.a.wrapped, 'line 1\nline 2');
  });

  test('= inside the value is part of the text', () => {
    const { data } = parseDocument(lines(
      '@Struct[a]',
      '  $query = a=1&b=2',
    ));
    assert.equal(data.a.query, 'a=1&b=2');
  });

  test('~ is null in any type', () => {
    const { data } = parseDocument(lines(
      '@Struct[a]',
      '  $text = ~',
      '  #number = ~',
      '  ?flag = ~',
    ));
    assert.deepEqual({ ...data.a }, { text: null, number: null, flag: null });
  });

  test('nesting by indentation (+obj:)', () => {
    const { data } = parseDocument(lines(
      '@Struct[order]',
      '  +customer:',
      '    $name = Ana',
      '    +address:',
      '      $street = Main Ave.',
      '  #id = 1001',
    ));
    assert.equal(data.order.customer.name, 'Ana');
    assert.equal(data.order.customer.address.street, 'Main Ave.');
    assert.equal(data.order.id, 1001);
  });

  test('-- closes the open object', () => {
    const { data } = parseDocument(lines(
      '@Struct[order]',
      '  +customer:',
      '    $name = Ana',
      '  --',
      '  #id = 1001',
    ));
    assert.equal(data.order.customer.name, 'Ana');
    assert.equal(data.order.id, 1001);
    assert.equal(data.order.customer.id, undefined);
  });

  test('@Route[api] goes to metadata.route', () => {
    const doc = parseDocument(lines(
      '@Route[api]',
      '  $method = POST',
      '  $endpoint = /api/v1/orders',
      '@Struct[a]',
      '  #b = 1',
    ));
    assert.equal(doc.metadata.route.method, 'POST');
    assert.equal(doc.metadata.route.endpoint, '/api/v1/orders');
    assert.equal(doc.data.route, undefined);
  });

  test('round-trip of the full payload (stringify → parse)', () => {
    const original = parseDocument(lines(
      '@Route[api]',
      '  $method = POST',
      '  $endpoint = /api/v1/orders',
      '@Struct[order]',
      '  #id = 1001',
      '  $status = active',
      '  ?paid = 1',
      '  *created = 2026-07-30T02:42:00Z',
      '  $note = ~',
      '  %roles = admin:rw, user:r',
      '  +customer:',
      '    $name = João Silva',
      '    +address:',
      '      $city = São Paulo',
      '@Table[items] $product | #qty | #price',
      'Notebook | 1 | 4500.5',
      'Mouse | 2 | 99.9',
    ));
    const text = stringify(original);
    const back = parseDocument(text);
    assert.deepEqual(JSON.parse(JSON.stringify(back.data)), JSON.parse(JSON.stringify(original.data)));
    assert.deepEqual({ ...back.metadata.route }, { ...original.metadata.route });
    assert.equal(stringify(back), text, 'the second stringify must be identical');
  });

  test('stringify emits a compact map (%) for a map read from %', () => {
    const doc = parseDocument(lines(
      '@Struct[a]',
      '  %roles = admin:rw, user:r',
    ));
    assert.match(stringify(doc), /^ {2}%roles = admin:rw, user:r$/m);
  });
});

// ── Lost (regressions and pending decisions) ──────────────

describe('Legacy — lost', () => {
  test('inline arrays in $ become an Array (fixed: PENDING 1.3)', () => {
    const text = lines(
      '@Struct[a]',
      '  $tags = [a, b, a, c]',
    );
    // 3 times: the 2nd and 3rd go through the shape-cache.
    for (let i = 0; i < 3; i++) {
      assert.deepEqual([...parseDocument(text).data.a.tags], ['a', 'b', 'a', 'c']);
    }
    if (DION.isNativeAvailable()) {
      assert.deepEqual([...DION.parseDocumentNative(text).data.a.tags], ['a', 'b', 'a', 'c']);
    }
  });

  test('[a, b] in a table cell is still text', () => {
    const { data } = parseDocument(lines(
      '@Table[t] $s | #n',
      '[a, b] | 1',
    ));
    assert.equal(data.t[0].s, '[a, b]');
  });

  test('the escape \\| in a table cell (fixed: PENDING 1.1)', () => {
    const { data } = parseDocument(lines(
      '@Table[t] $text | #n',
      String.raw`x\|y | 1`,
    ));
    assert.deepEqual({ ...data.t[0] }, { text: 'x|y', n: 1 });
  });

  test('text with | in a table survives the round-trip (fixed: PENDING 1.2)', () => {
    const texts = ['x|y', '|', 'a | b', String.raw`a\|b`, String.raw`end\ `, String.raw`a\\`, '"q|"', '1', '~'];
    const doc = parseDocument(lines(
      '@Table[t] $text | #n',
      'xy | 1',
    ));
    doc.data.t = texts.map((text, n) => ({ text, n }));
    const out = stringify(doc);
    assert.match(out, /^"x\\\|y" \| 0$/m, 'stringify writes \\| in the cell');
    const back = parseDocument(out);
    assert.deepEqual(back.data.t.map(r => r.text), texts);
    if (DION.isNativeAvailable()) {
      assert.deepEqual(DION.parseDocumentNative(out).data.t.map(r => r.text), texts);
    }
  });

  test('@POST /path as a short form of @Route (decision 3.3)', () => {
    const doc = parseDocument(lines(
      '@POST /api/v1/orders',
      '@Struct[a]',
      '  #b = 1',
    ));
    assert.equal(doc.metadata.route.method, 'POST');
    assert.equal(doc.metadata.route.endpoint, '/api/v1/orders');
  });

  // Decision 3.1 (2026-11-23): instead of going back to the drafts' rule, the ambiguous
  // case becomes an error; an intentionally empty object is written with `--`.
  test('a field in the +obj: column is an AMBIGUOUS_INDENT error (decision 3.1)', () => {
    assert.throws(() => parseDocument(lines(
      '@Struct[order]',
      '  +customer:',
      '  $name = Ana',
    )), (e) => e.code === 'AMBIGUOUS_INDENT' && e.line === 3);
    const { data } = parseDocument(lines('@Struct[p]', '  +empty:', '    --', '  $name = Ana'));
    assert.deepEqual(JSON.parse(JSON.stringify(data)), { p: { empty: {}, name: 'Ana' } });
  });
});

// ── Found while building the round-trip (not a legacy case) ────

describe('Round-trip — arrays and sets (PENDING 1.4 and 1.5)', () => {
  const parsers = () => [parseDocument, ...(DION.isNativeAvailable() ? [DION.parseDocumentNative] : [])];

  test('an array with repetitions goes out as $ and comes back the same', () => {
    const text = lines('@Struct[a]', '  $tags = [a, b, a, c]');
    const out = stringify(parseDocument(text));
    assert.match(out, /^ {2}\$tags = \[a, b, a, c\]$/m);
    for (const parse of parsers()) assert.deepEqual([...parse(out).data.a.tags], ['a', 'b', 'a', 'c']);
  });

  test('items with , [ ] | \\ and quotes survive', () => {
    const items = ['a, b', '[x]', 'p|q', String.raw`c:\dir`, '"q"', ''];
    const out = stringify({ data: { a: { items, other: [] } }, metadata: {} });
    for (const parse of parsers()) {
      const { a } = parse(out).data;
      assert.deepEqual([...a.items], items);
      assert.deepEqual([...a.other], []);
    }
  });

  test('a JS Set goes out as & and keeps its items', () => {
    const out = stringify({ data: { a: { tags: new Set(['x', 'y, z']) } }, metadata: {} });
    assert.match(out, /^ {2}&tags = \[x, y\\, z\]$/m);
    for (const parse of parsers()) assert.deepEqual([...parse(out).data.a.tags], ['x', 'y, z']);
  });

  test('& read back keeps the same items (as $, already without repetitions)', () => {
    const doc = parseDocument(lines('@Struct[a]', '  &tags = [new, urgent, new]'));
    const back = parseDocument(stringify(doc));
    assert.deepEqual([...back.data.a.tags], ['new', 'urgent']);
  });
});
