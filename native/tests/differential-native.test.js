'use strict';

const { requireJs, JS_DIR } = require('./helpers/dion-js');

/**
 * Observable parity between the explicit JavaScript parser and the public
 * native route. Runs with the accelerator tests, once the addon is built.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const DION = requireJs('src');
const { parse: parseJavaScript } = requireJs('src/parser/parser');

const ROOT = JS_DIR; // the JS project's conformance/, the reference

function fixtures(kind) {
  const dir = path.join(ROOT, 'conformance', kind);
  return fs.readdirSync(dir)
    .filter((file) => file.endsWith('.dion'))
    .sort()
    .map((file) => ({ file, input: fs.readFileSync(path.join(dir, file), 'utf8') }));
}

function capture(fn) {
  try {
    fn();
    return null;
  } catch (error) {
    return error;
  }
}

function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
  }
  return value;
}

test('JS × Rust parity: valid fixtures', { skip: !DION.isNativeAvailable() }, () => {
  for (const { file, input } of fixtures('valid')) {
    assert.deepEqual(
      normalize(DION.parseDocument(input)),
      normalize(parseJavaScript(input)),
      `Different result for conformance/valid/${file}`
    );
  }
});

test('JS × Rust parity: invalid fixtures', { skip: !DION.isNativeAvailable() }, () => {
  for (const { file, input } of fixtures('invalid')) {
    const jsError = capture(() => parseJavaScript(input));
    const nativeError = capture(() => DION.parseDocument(input));

    assert.ok(jsError, `The JS parser should reject ${file}`);
    assert.ok(nativeError, `The Rust parser should reject ${file}`);
    assert.equal(nativeError.name, jsError.name, `${file}: error class`);
    assert.equal(nativeError.code, jsError.code, `${file}: error code`);
    assert.equal(nativeError.line, jsError.line, `${file}: line`);
    assert.equal(nativeError.column, jsError.column, `${file}: column`);

    // parseDocument rechecks Rust errors through JS; here Rust alone must
    // refuse too, with the same code (it used to ignore @Foo).
    const raw = capture(() => DION.parseDocumentNative(input));
    assert.ok(raw, `Rust (parseDocumentNative) should reject ${file}`);
    assert.equal(raw.code, jsError.code, `${file}: Rust error code (${raw.message})`);
    assert.equal(raw.name, jsError.name, `${file}: Rust error class`);
    assert.equal(raw.line, jsError.line, `${file}: Rust error line`);
  }
});
