'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DION = require('../src');
const { parse } = require('../src/parser/parser');
const { generateFromParsed: toTypeScript } = require('../src/schema/generators/typescript');
const { generateFromParsed: toJSONSchema } = require('../src/schema/generators/json-schema');

const SCHEMA = `@Model[User]
  $name
  #age
  ?active
  &groups
  $tags[]
`;

test('@Model: fields without "=" become typed declarations', () => {
  const { data } = parse(SCHEMA);
  assert.deepEqual(data.__model__User, {
    name: 'User',
    fields: [
      { name: 'name', symbol: '$', isArray: false },
      { name: 'age', symbol: '#', isArray: false },
      { name: 'active', symbol: '?', isArray: false },
      { name: 'groups', symbol: '&', isArray: false },
      { name: 'tags', symbol: '$', isArray: true },
    ],
  });
});

test('@Model: stringify and parse round-trip', () => {
  const doc = parse(SCHEMA);
  assert.deepEqual(parse(DION.stringify(doc)), doc);
});

test('@Model: generates TypeScript and JSON Schema', () => {
  const { data } = parse(SCHEMA);
  const ts = toTypeScript(data);
  assert.match(ts, /export interface User \{/);
  assert.match(ts, /age: number;/);
  assert.match(ts, /tags: string\[\];/);
  assert.ok(toJSONSchema(data));
});

test('@Model: examples/api.dion is accepted by both parsers', () => {
  const text = fs.readFileSync(path.join(__dirname, '..', 'examples', 'api.dion'), 'utf8');
  const js = parse(text);
  assert.ok(js.data.__model__User);
  assert.ok(js.data.__model__GPSTransaction);
  // Native when available. JSON normalizes the JS parser's null prototype.
  assert.deepEqual(JSON.parse(JSON.stringify(DION.parseDocument(text))), JSON.parse(JSON.stringify(js)));
});

test('@Model: a field with a value is rejected', () => {
  assert.throws(() => parse('@Model[U]\n  $name = x\n'), { code: 'MODEL_FIELD_VALUE', line: 2 });
});

// ── Runtime validation ───────────────────────────

const MODEL = DION.parseDocument(`@Model[User]
  $name
  #age
  ?active
  *created
  %permissions
  &groups
  $tags[]
`).data.__model__User;

const VALID = {
  name: 'Ana', age: 30, active: true, created: '2026-11-23T10:00:00Z',
  permissions: { admin: 'rw' }, groups: ['a', 'b'], tags: ['x', 'x'],
};

test('validateModel: a conforming object is valid', () => {
  assert.deepEqual(DION.validateModel(VALID, MODEL), { valid: true, errors: [] });
  assert.equal(DION.validateModel({ ...VALID, name: null }, MODEL).valid, true, 'null is accepted');
});

test('validateModel: reports a missing field, a wrong type and an extra field', () => {
  const { valid, errors } = DION.validateModel({
    ...VALID, age: '30', created: '2026-11-23', groups: ['a', 'a'], tags: ['x', 1], extra: 1, active: undefined,
  }, MODEL);
  assert.equal(valid, false);
  const got = errors.map((e) => `${e.code}:${e.path}`).sort();
  assert.deepEqual(got, [
    'MODEL_TYPE_MISMATCH:active',
    'MODEL_TYPE_MISMATCH:age',
    'MODEL_TYPE_MISMATCH:created',
    'MODEL_TYPE_MISMATCH:groups',
    'MODEL_TYPE_MISMATCH:tags[1]',
    'MODEL_UNKNOWN_FIELD:extra',
  ]);
  const { name, ...withoutName } = VALID;
  assert.equal(DION.validateModel(withoutName, MODEL).errors[0].code, 'MODEL_MISSING_FIELD');
  assert.equal(DION.validateModel({ ...VALID, extra: 1 }, MODEL, { allowExtra: true }).valid, true);
});

test('validateModel: validates a parsed @Struct from the same document', () => {
  const doc = DION.parseDocument(`@Model[Point]
  #x
  #y
@Struct[p]
  #x = 1
  $y = abc
`);
  const r = DION.validateModel(doc.data.p, doc.data.__model__Point);
  assert.deepEqual(r.errors.map((e) => e.path), ['y']);
});

test('CLI: convert --to ts and --to json-schema generate types from the @Models', () => {
  const { execFileSync } = require('node:child_process');
  const cli = path.join(__dirname, '..', 'src', 'cli', 'index.js');
  const file = path.join(__dirname, '..', 'conformance', 'valid', 'model.dion');
  const ts = execFileSync(process.execPath, [cli, 'convert', file, '--to', 'ts'], { encoding: 'utf8' });
  assert.match(ts, /export interface User \{[\s\S]*age: number;[\s\S]*tags: string\[\];/);
  const js = JSON.parse(execFileSync(process.execPath, [cli, 'convert', file, '--to', 'json-schema'], { encoding: 'utf8' }));
  assert.equal(js.definitions.User.properties.age.type, 'number');
});
