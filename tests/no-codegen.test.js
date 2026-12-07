'use strict';

// Where generating code is forbidden (Content-Security-Policy without 'unsafe-eval' in
// the browser, or node --disallow-code-generation-from-strings), `new Function`
// throws EvalError. The fast paths that generate code (fast-table,
// shape-cache and the stringify writers) must fall back to the common path, with
// the same result. Before, the fast @Table read threw the EvalError.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const DION = require('../src');

const SRC = path.join(__dirname, '..', 'src');

const NAMES = ['Ana', 'Bruno', 'Carla', 'Davi'];
const table = '@Table[t] #id | $name | ?active | #price\n'
  + Array.from({ length: 2000 }, (_, i) => `${i} | ${NAMES[i % 4]} | ${i % 2} | ${i % 7 ? (i * 1.5).toFixed(1) : '~'}`).join('\n') + '\n';
const struct = '@Struct[app]\n  $name = api\n  #port = 8080\n  ?debug = 0\n  +db:\n    $host = localhost\n    #pool = 10\n';

/** The same work, in a process where code generation is forbidden. */
const SCRIPT = `
  const DION = require(${JSON.stringify(SRC)});
  let blocked = false;
  try { new Function('return 1'); } catch (e) { blocked = e instanceof EvalError; }
  if (!blocked) throw new Error('code generation should be forbidden');
  const [table, struct] = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
  const out = { table: DION.parseDocument(table).data, structs: [] };
  for (let i = 0; i < 6; i++) out.structs.push(DION.parseDocument(struct).data);
  out.text = DION.stringify({ metadata: {}, data: out.table });
  process.stdout.write(JSON.stringify(out));`;

test('without code generation: parsing a repeated @Table and @Struct and stringify give the same result', () => {
  const child = JSON.parse(execFileSync(process.execPath,
    ['--disallow-code-generation-from-strings', '-e', SCRIPT],
    { input: JSON.stringify([table, struct]), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
  const here = DION.parseDocument(table).data;
  assert.deepEqual(child.table, JSON.parse(JSON.stringify(here)));
  const s = JSON.parse(JSON.stringify(DION.parseDocument(struct).data));
  for (const got of child.structs) assert.deepEqual(got, s);
  assert.equal(child.text, DION.stringify({ metadata: {}, data: here }));
});
