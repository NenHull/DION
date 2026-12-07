'use strict';

// The examples on the "DION in 5 minutes" page are read by the parser (those
// marked with `<!-- expect-error: CODE -->` give that error), and the playground
// is generated with the browser bundle embedded.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const DION = require('../src');
const { buildPlayground } = require('../scripts/build-playground');

test('docs/DION_IN_5_MINUTES.md: every DION example reads the way the page says', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'docs', 'DION_IN_5_MINUTES.md'), 'utf8').replace(/\r\n/g, '\n');
  const blocks = [...page.matchAll(/(?:<!-- expect-error: (\w+) -->\n)?```dion\n([\s\S]*?)```/g)];
  assert.ok(blocks.length >= 5, 'the page has examples');
  for (const [, code, text] of blocks) {
    if (code) assert.throws(() => DION.parse(text), { code }, text);
    else assert.doesNotThrow(() => DION.parse(text), text);
  }
});

test('playground: a single HTML with the bundle embedded and valid page code', () => {
  const html = buildPlayground();
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(!html.includes('/*__DION_BUNDLE__*/'), 'marker replaced');
  const script = html.slice(html.indexOf('<script type="module">') + 22, html.lastIndexOf('</script>'));
  assert.match(script, /const DION = __require\("src\/browser\.js"\);/);
  assert.doesNotMatch(script, /^export /m, 'no export in the page module');
  assert.doesNotThrow(() => new vm.Script(script), 'the page module compiles');
});

test('README.md: the charts match scripts/charts.js (run npm run charts:write)', () => {
  const { updateReadme } = require('../scripts/charts');
  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(updateReadme(readme), readme);
});
