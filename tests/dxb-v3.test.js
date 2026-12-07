'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { encodeTable, encodeTableV3 } = require('../src/dxb/encoder');
const { decodeTable } = require('../src/dxb/decoder');
const { DxbDecodeError } = require('../src/core/errors');

describe('DXB v3: compact columnar encoding', () => {
  test('basic roundtrip with mixed types', () => {
    const rows = [
      { name: 'Maria', age: 28, active: true, created: '2026-07-30T10:00:00Z' },
      { name: 'Joao', age: 35, active: false, created: '2026-07-30T11:00:00Z' },
    ];
    const buf = encodeTableV3(rows);
    const decoded = decodeTable(buf);
    assert.deepEqual(decoded.rows, rows);
    assert.deepEqual(decoded.columns, ['name', 'age', 'active', 'created']);
  });

  test('magic and version: header points to version 3', () => {
    const buf = encodeTableV3([{ a: 1 }]);
    assert.equal(buf.slice(0, 2).toString('ascii'), 'DX');
    assert.equal(buf[2] >> 4, 3);
  });

  test('validity bitmap: nulls in different columns per row', () => {
    const rows = [
      { a: 1, b: 'x', c: true },
      { a: null, b: 'y', c: null },
      { a: 3, b: null, c: false },
    ];
    const buf = encodeTableV3(rows);
    const decoded = decodeTable(buf);
    assert.deepEqual(decoded.rows, rows);
  });

  test('fully null column (typeCode NULL)', () => {
    const rows = [{ a: 1, b: null }, { a: 2, b: null }];
    const buf = encodeTableV3(rows);
    const decoded = decodeTable(buf);
    assert.deepEqual(decoded.rows, rows);
  });

  test('NUMBER: a column of small integers uses VARINT_ZIGZAG (smaller than RAW)', () => {
    const rows = [];
    for (let i = 0; i < 100; i++) rows.push({ id: i });
    const bufV3 = encodeTableV3(rows);
    const bufV2 = encodeTable(rows);
    // v3 must be much smaller: 1 byte/value (varint) vs 9 bytes/value (opcode+f64) in v2
    assert.ok(bufV3.length < bufV2.length / 2, `expected v3 (${bufV3.length}) much smaller than v2 (${bufV2.length})`);
    const decoded = decodeTable(bufV3);
    assert.deepEqual(decoded.rows, rows);
  });

  test('NUMBER: a column with a non-integer float falls back to RAW', () => {
    const rows = [{ v: 3.14 }, { v: 2.71 }, { v: -1.5 }];
    const buf = encodeTableV3(rows);
    const decoded = decodeTable(buf);
    assert.deepEqual(decoded.rows, rows);
  });

  test('NUMBER: a column with a value outside the safe varint range falls back to RAW', () => {
    const rows = [{ v: 2 ** 31 }, { v: 100 }];
    const buf = encodeTableV3(rows);
    const decoded = decodeTable(buf);
    assert.deepEqual(decoded.rows, rows);
  });

  test('NUMBER: negatives and zero round-trip correctly through varint', () => {
    const rows = [{ v: 0 }, { v: -1 }, { v: -1000000 }, { v: 1000000 }];
    const buf = encodeTableV3(rows);
    const decoded = decodeTable(buf);
    assert.deepEqual(decoded.rows, rows);
  });

  test('BOOLEAN: bit-packed roundtrips correctly', () => {
    const rows = [];
    for (let i = 0; i < 50; i++) rows.push({ flag: i % 3 === 0 });
    const buf = encodeTableV3(rows);
    const decoded = decodeTable(buf);
    assert.deepEqual(decoded.rows, rows);
  });

  test('DATETIME roundtrips correctly', () => {
    const rows = [
      { created: '2026-01-01T00:00:00Z' },
      { created: '2026-12-31T23:59:59-03:00' },
    ];
    const buf = encodeTableV3(rows);
    const decoded = decodeTable(buf);
    assert.deepEqual(decoded.rows, rows);
  });

  test('a large table (500 rows) is significantly smaller than v2', () => {
    const rows = [];
    for (let i = 0; i < 500; i++) {
      rows.push({ id: i, name: `user_${i % 20}`, active: i % 2 === 0, score: i * 1.5 });
    }
    const bufV2 = encodeTable(rows);
    const bufV3 = encodeTableV3(rows);
    assert.ok(bufV3.length < bufV2.length, `v3 (${bufV3.length}) must be smaller than v2 (${bufV2.length})`);
    const decoded = decodeTable(bufV3);
    assert.deepEqual(decoded.rows, rows);
  });

  test('DXB v2 keeps working with no regression after v3 was introduced', () => {
    const rows = [{ name: 'Ana', age: 40 }];
    const buf = encodeTable(rows);
    assert.equal(buf[2] >> 4, 2);
    const decoded = decodeTable(buf);
    assert.deepEqual(decoded.rows, rows);
  });

  test('an unknown encodingMode throws DxbDecodeError', () => {
    const buf = encodeTableV3([{ a: 1 }]);
    // Finds the columns section (after the 6b header + TLV) and corrupts the
    // encodingMode of the first field (last byte of the column entry).
    const extLen = buf[5];
    const colSectionStart = 6 + extLen;
    const nameLen = buf[colSectionStart];
    const encodingModeOffset = colSectionStart + 1 + nameLen + 1;
    const corrupted = Buffer.from(buf);
    corrupted[encodingModeOffset] = 0x02; // DICTIONARY — reserved, not supported
    assert.throws(() => decodeTable(corrupted), DxbDecodeError);
  });

  test('an invalid checksum in v3 throws DxbDecodeError', () => {
    const buf = encodeTableV3([{ a: 1 }, { a: 2 }]);
    const corrupted = Buffer.from(buf);
    corrupted[corrupted.length - 1] ^= 0xFF; // corrupts the last byte of the payload
    assert.throws(() => decodeTable(corrupted), DxbDecodeError);
  });

  test('rejects empty rows', () => {
    assert.throws(() => encodeTableV3([]), TypeError);
  });

  // Since 2026-12-05 the rows are built at the end, from the column
  // vectors, by a generated literal. These cases pin down what the old loop
  // (key by key) did and the literal must not change.
  test('rows built from the vectors: key order, plain objects and UTF-8 text', () => {
    const rows = Array.from({ length: 300 }, (_, i) => ({
      id: i, name: i % 7 ? `São ${i} 😀` : null, ok: i % 3 === 0, x: i % 5 ? i / 4 : null,
    }));
    const decoded = decodeTable(encodeTableV3(rows));
    assert.deepEqual(decoded.rows, rows);
    for (const r of decoded.rows) {
      assert.deepEqual(Object.keys(r), ['id', 'name', 'ok', 'x']);
      assert.equal(Object.getPrototypeOf(r), Object.prototype);
    }
  });

  test('column names: repeated, numeric and quoted decode as before', () => {
    // Repeated key: position of the first, value of the last (like writing key by key).
    const buf = encodeTableV3([{ a: 1, b: 'x' }]);
    const dup = Buffer.from(buf.toString('latin1').replace('\u0001b', '\u0001a'), 'latin1');
    const r = decodeTable(dup, { verifyChecksum: false }).rows[0];
    assert.deepEqual(Object.keys(r), ['a']);
    assert.equal(r.a, 'x');

    const odd = decodeTable(encodeTableV3([{ 2: 'two', 1: 'one', '"q"': 'quotes', 'x y': true }])).rows[0];
    assert.deepEqual(odd, { 1: 'one', 2: 'two', '"q"': 'quotes', 'x y': true });

  });

  test('NULL-typed column: a present row has no key, an absent one is null', () => {
    // The encoder never writes the NULL type; this swaps column b's type (the byte
    // after the name) and marks row 0 as present in its bitmap, which,
    // with no values, is the last byte.
    const buf = Buffer.from(encodeTableV3([{ a: 1, b: null }, { a: 2, b: null }]));
    const nameAt = buf.indexOf(Buffer.from([1, 0x62])); // tamanho 1 + "b"
    assert.ok(nameAt > 0);
    buf[nameAt + 2] = 0x04; // OP.NULL
    buf[buf.length - 1] = 0b01;
    const rows = decodeTable(buf, { verifyChecksum: false }).rows;
    assert.deepEqual(rows.map((x) => Object.keys(x)), [['a'], ['a', 'b']]);
    assert.equal(rows[1].b, null);
  });

  test('CRC-32: zlib\'s (when present) and the JS table give the same value', () => {
    const { crc32 } = require('../src/dxb/encoder');
    const table = (buf) => {
      let c = 0xFFFFFFFF;
      for (const b of buf) {
        c ^= b;
        for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
      }
      return (c ^ 0xFFFFFFFF) >>> 0;
    };
    for (const s of ['', '123456789', 'DION ✓ São Paulo', 'x'.repeat(10000)]) {
      const b = Buffer.from(s);
      assert.equal(crc32(b), table(b), s.slice(0, 20));
    }
  });
});

describe('DXB: decoder hardening', () => {
  test('a column named __proto__ is rejected', () => {
    const rows = [JSON.parse('{"__proto__": 1, "a": 2}')];
    for (const encode of [encodeTable, encodeTableV3]) {
      assert.throws(() => decodeTable(encode(rows)), { code: 'PROTOTYPE_POLLUTION' });
    }
  });

  test('encodeTableV3 refuses mixed-type columns instead of corrupting values', () => {
    assert.throws(() => encodeTableV3([{ v: true }, { v: 'false' }]), TypeError);
    assert.throws(() => encodeTableV3([{ v: 1 }, { v: 'abc' }]), TypeError);
    // Plain strings and RFC 3339 timestamps still coexist as a STRING column.
    const rows = [{ d: '2026-01-01T00:00:00Z' }, { d: 'plain' }];
    assert.deepEqual(decodeTable(encodeTableV3(rows)).rows, rows);
  });

  test('decodeTable rejects truncated v2 streams missing OP.END', () => {
    const full = encodeTable([{ a: 1, b: 2 }, { a: 3, b: 4 }], { checksum: false });
    assert.throws(() => decodeTable(full.subarray(0, full.length - 1), { verifyChecksum: false }), DxbDecodeError);
    assert.throws(() => decodeTable(full.subarray(0, full.length - 4), { verifyChecksum: false }), DxbDecodeError);
  });
});
