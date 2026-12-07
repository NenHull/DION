'use strict';

/**
 * Benchmark Profile HEADER — Fast Header isolation
 *
 * Measures the Fast Header with the same inert 4 KiB payload attached. So the
 * observed difference comes from the header/TLV and the N-API crossing, not the payload.
 *
 * Goal: quantify the fraction of the time spent only on the header
 * as a percentage of the total parse (target: < 5% on payloads > 1 KB).
 */

const { runCase } = require('../engine');
const { isNativeAvailable, parseFastHeaderNative } = require('../../src/index');

/**
 * Builds a valid 6-byte DION Fast Header + TLV extensions.
 * @param {object} opts
 * @param {number} [opts.payloadLen] - TLV 0x01
 * @param {number} [opts.schemaId]  - TLV 0x02
 * @param {number} [opts.rowCount]  - TLV 0x03
 * @returns {Buffer}
 */
function buildFastHeader({ payloadLen, schemaId, rowCount, padding = 0 } = {}) {
  const tlvs = [];

  function addTlv(tag, value) {
    const buf = Buffer.alloc(6);
    buf[0] = tag;
    buf[1] = 4;
    buf.writeUInt32LE(value >>> 0, 2);
    tlvs.push(buf);
  }

  if (payloadLen != null) addTlv(0x01, payloadLen);
  if (schemaId   != null) addTlv(0x02, schemaId);
  if (rowCount   != null) addTlv(0x03, rowCount);
  // A zero-length unknown TLV: valid and deliberately ignored by the
  // decoder. It is used to measure 8- and 26-byte headers without changing the payload.
  for (let i = 0; i < padding; i++) tlvs.push(Buffer.from([0x7f, 0x00]));

  const extLen = tlvs.reduce((s, b) => s + b.length, 0);
  const base = Buffer.from([
    0x44, 0x58,           // Magic: "DX"
    (2 << 4) | 1,         // Version=2, Profile=1
    0x07,                 // Flags: bits 0,1,2 set
    8,                    // ColCount
    extLen,               // ExtLen
  ]);

  return Buffer.concat([base, ...tlvs]);
}

function runProfileHeader(opts = {}) {
  if (!isNativeAvailable()) {
    console.warn('  ⚠ Native Rust addon not available — Profile HEADER skipped.');
    return null;
  }

  const payload = Buffer.alloc(4096, 0x61);
  const documentHeader = Buffer.concat([buildFastHeader(), payload]);
  const blockHeader = Buffer.concat([buildFastHeader({ padding: 1 }), payload]);
  const lineHeader = Buffer.concat([
    buildFastHeader({ payloadLen: payload.length, schemaId: 42, rowCount: 500, padding: 1 }),
    payload,
  ]);

  const cases = [
    runCase({
      name: 'FastHeader 6B (document, 4KiB payload)',
      parseFn:     (buf) => parseFastHeaderNative(buf),
      stringifyFn: (obj) => JSON.stringify(obj),
      text:        documentHeader,
      parsed:      parseFastHeaderNative(documentHeader),
      ...opts,
    }),
    runCase({
      name: 'FastHeader 8B (block, unknown TLV)',
      parseFn:     (buf) => parseFastHeaderNative(buf),
      stringifyFn: (obj) => JSON.stringify(obj),
      text:        blockHeader,
      parsed:      parseFastHeaderNative(blockHeader),
      ...opts,
    }),
    runCase({
      name: 'FastHeader 26B (row, 3 TLVs + extension)',
      parseFn:     (buf) => parseFastHeaderNative(buf),
      stringifyFn: (obj) => JSON.stringify(obj),
      text:        lineHeader,
      parsed:      parseFastHeaderNative(lineHeader),
      ...opts,
    }),
  ];

  return {
    profile: 'HEADER',
    description: 'DXB Fast Header — 6/8/26 bytes, identical 4 KiB payload; includes the N-API crossing',
    itemCount: 1,
    cases,
  };
}

module.exports = { runProfileHeader };
