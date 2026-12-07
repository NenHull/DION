'use strict';

/**
 * Sanity checks for the VS Code extension (editors/vscode): valid JSON, the
 * referenced files exist and every grammar regex compiles. TextMate regexes
 * run on Oniguruma; JS RegExp covers the syntax used here.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'editors', 'vscode');
const readJSON = (file) => JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8'));

function collectRegexes(node, out = []) {
  if (Array.isArray(node)) {
    node.forEach((n) => collectRegexes(n, out));
  } else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if ((k === 'match' || k === 'begin' || k === 'end') && typeof v === 'string') out.push(v);
      else collectRegexes(v, out);
    }
  }
  return out;
}

test('extension: the manifest points to files that exist', () => {
  const pkg = readJSON('package.json');
  const lang = pkg.contributes.languages[0];
  assert.deepEqual(lang.extensions, ['.dion']);
  assert.ok(fs.existsSync(path.join(DIR, lang.configuration)));
  assert.ok(fs.existsSync(path.join(DIR, pkg.contributes.grammars[0].path)));
  readJSON('language-configuration.json');
});

test('extension: every grammar regex compiles', () => {
  const grammar = readJSON('syntaxes/dion.tmLanguage.json');
  const regexes = collectRegexes(grammar);
  assert.ok(regexes.length > 20);
  for (const re of regexes) assert.doesNotThrow(() => new RegExp(re), re);
});

test('extension: the cell separator ignores \\| and accepts \\\\|', () => {
  const grammar = readJSON('syntaxes/dion.tmLanguage.json');
  const pipe = new RegExp(grammar.repository.pipe.match, 'g');
  const count = (s) => (s.match(pipe) || []).length;
  assert.equal(count('a | b | c'), 2);
  assert.equal(count(String.raw`x\|y | 1`), 1);
  assert.equal(count(String.raw`a\\| 2`), 1);
});
