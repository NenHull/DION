'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { parseFastHeader } = require('../src/dxb/header');

const FIXTURES_DIR = path.join(__dirname, '..', 'conformance', 'dxb', 'headers');

function readFixture(name) {
  const entries = {};
  const text = fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8');
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx !== -1) entries[line.slice(0, idx)] = line.slice(idx + 1);
  }
  entries.buffer = Buffer.from(entries.bytes.split(/\s+/).map((hex) => parseInt(hex, 16)));
  return entries;
}

for (const name of fs.readdirSync(FIXTURES_DIR).filter((file) => file.endsWith('.dxbh')).sort()) {
  test(`DXB header fixture: ${name}`, () => {
    const fixture = readFixture(name);
    if (fixture.jsError) {
      assert.throws(
        () => parseFastHeader(fixture.buffer),
        (error) => error.code === fixture.jsError
      );
      return;
    }

    const header = parseFastHeader(fixture.buffer);
    for (const [key, rawValue] of Object.entries(fixture)) {
      if (['bytes', 'buffer'].includes(key)) continue;
      assert.equal(header[key], Number(rawValue), `${key} must match the fixture`);
    }
  });
}
