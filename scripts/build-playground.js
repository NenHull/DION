#!/usr/bin/env node
'use strict';

/**
 * Generates the playground: a single HTML file (dist/playground.html) with the portable
 * entry point (browser/dion.browser.mjs) embedded. It opens straight from disk, without a
 * server: a module imported from file:// would be blocked by the browser.
 *
 *   npm run playground            # generates it and shows the path
 *   node scripts/build-playground.js --out <file>
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TEMPLATE = path.join(ROOT, 'playground', 'template.html');
const BUNDLE = path.join(ROOT, 'browser', 'dion.browser.mjs');
const outArg = process.argv.indexOf('--out');
const OUT = outArg === -1 ? path.join(ROOT, 'dist', 'playground.html') : path.resolve(process.argv[outArg + 1]);
const MARK = '/*__DION_BUNDLE__*/';

/** Playground HTML with the bundle embedded. */
function buildPlayground() {
  const template = fs.readFileSync(TEMPLATE, 'utf8');
  if (!template.includes(MARK)) throw new Error(`${path.relative(ROOT, TEMPLATE)}: the ${MARK} marker is missing`);
  // In the HTML, the bundle and the page's code live in the same module: the exports
  // at the end of the bundle are removed (the page uses the DION constant).
  let bundle = fs.readFileSync(BUNDLE, 'utf8').replace(/\r\n/g, '\n');
  const cut = bundle.lastIndexOf('\nexport default DION;');
  if (cut === -1) throw new Error('browser/dion.browser.mjs: unexpected end (run npm run build:browser)');
  bundle = bundle.slice(0, cut + 1);
  // "</script" inside the code would close the tag in the HTML.
  if (/<\/script/i.test(bundle)) bundle = bundle.replace(/<\/script/gi, '<\\/script');
  return template.replace(MARK, () => bundle);
}

if (require.main === module) {
  const html = buildPlayground();
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, html);
  console.log(`Playground generated: ${OUT}`);
  console.log('Open the file in the browser (works without a server).');
}

module.exports = { buildPlayground };
