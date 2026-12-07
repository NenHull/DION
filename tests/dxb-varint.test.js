'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  encodeZigzagVarint,
  decodeZigzagVarint,
  isVarintEligible,
  VARINT_SAFE_LIMIT,
} = require('../src/dxb/varint');

const ROUNDTRIP_VALUES = [
  0, 1, -1, 42, -42, 127, 128, -128, 300, -300,
  1_000_000, -1_000_000, 2_147_483_646, -2_147_483_647,
  2 ** 30, -(2 ** 30),
];

test('varint+zigzag: round trip keeps the exact value', () => {
  for (const v of ROUNDTRIP_VALUES) {
    const bytes = Buffer.from(encodeZigzagVarint(v));
    const { value, bytesRead } = decodeZigzagVarint(bytes, 0);
    assert.equal(value, v, `value ${v} did not round-trip correctly`);
    assert.equal(bytesRead, bytes.length);
  }
});

test('varint+zigzag: valores pequenos usam 1 byte', () => {
  assert.equal(encodeZigzagVarint(0).length, 1);
  assert.equal(encodeZigzagVarint(-1).length, 1);
  assert.equal(encodeZigzagVarint(1).length, 1);
  assert.equal(encodeZigzagVarint(63).length, 1);
});

test('varint+zigzag: decode reads from an offset inside a larger buffer', () => {
  const prefix = Buffer.from([0xAA, 0xBB]);
  const encoded = Buffer.from(encodeZigzagVarint(123456));
  const buf = Buffer.concat([prefix, encoded, Buffer.from([0xFF])]);
  const { value, bytesRead } = decodeZigzagVarint(buf, 2);
  assert.equal(value, 123456);
  assert.equal(bytesRead, encoded.length);
});

test('varint: truncated buffer throws RangeError', () => {
  const encoded = Buffer.from(encodeZigzagVarint(1_000_000)); // multi-byte
  const truncated = encoded.subarray(0, encoded.length - 1);
  assert.throws(() => decodeZigzagVarint(truncated, 0), RangeError);
});

test('isVarintEligible: aceita inteiros dentro da faixa segura', () => {
  assert.equal(isVarintEligible(0), true);
  assert.equal(isVarintEligible(-1), true);
  assert.equal(isVarintEligible(VARINT_SAFE_LIMIT - 1), true);
  assert.equal(isVarintEligible(-(VARINT_SAFE_LIMIT - 1)), true);
});

test('isVarintEligible: rejects out-of-range values or non-integers', () => {
  assert.equal(isVarintEligible(VARINT_SAFE_LIMIT), false);
  assert.equal(isVarintEligible(-VARINT_SAFE_LIMIT), false);
  assert.equal(isVarintEligible(3.14), false);
  assert.equal(isVarintEligible(NaN), false);
});
