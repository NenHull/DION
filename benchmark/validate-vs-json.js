'use strict';

/**
 * End to end: receive a body and have the data WITH guaranteed types.
 *
 *   JSON.parse + validation  ×  DION.parseDocument (types already come checked)
 *
 * DION validates the types during the parse (`#` number, `?` boolean, `*` date
 * with a timezone…). With JSON, the same level of guarantee needs a validator afterwards.
 * Validators compared:
 *  - by hand (the fastest possible case for JSON — always runs);
 *  - ajv and zod, if they are installed (`npm i -D ajv zod`); otherwise, they are left out.
 *
 * Usage: npm run benchmark:validate
 * Prints medians; DION/JSON < 1 = DION faster.
 */

const path = require('path');
const DION = require(path.join(__dirname, '..', 'src'));

const tryRequire = (name) => { try { return require(name); } catch { return null; } };
const Ajv = tryRequire('ajv');
const zod = tryRequire('zod');

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;
const NAMES = ['Maria Silva', 'João Santos', 'Ana Oliveira', 'Pedro Costa', 'Lucia Ferreira'];

let sink;
function bench(fn, minMs = 400) {
  for (let i = 0; i < 10; i++) sink = fn();
  const t = [];
  const end = Date.now() + minMs;
  while (Date.now() < end || t.length < 20) {
    const s = process.hrtime.bigint();
    sink = fn();
    t.push(Number(process.hrtime.bigint() - s) / 1e6);
  }
  t.sort((a, b) => a - b);
  return t[t.length >> 1];
}

// ── Validators of the same contract: { t: [{ id, name, price, active, created }] } ──

function validateByHand(doc) {
  const rows = doc && doc.t;
  if (!Array.isArray(rows)) throw new TypeError('t must be an array');
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (typeof r !== 'object' || r === null) throw new TypeError(`t[${i}] must be an object`);
    if (typeof r.id !== 'number' || !Number.isFinite(r.id)) throw new TypeError(`t[${i}].id`);
    if (typeof r.name !== 'string') throw new TypeError(`t[${i}].name`);
    if (typeof r.price !== 'number' || !Number.isFinite(r.price)) throw new TypeError(`t[${i}].price`);
    if (typeof r.active !== 'boolean') throw new TypeError(`t[${i}].active`);
    if (typeof r.created !== 'string' || !RFC3339.test(r.created)) throw new TypeError(`t[${i}].created`);
  }
  return doc;
}

const validators = [['by hand', validateByHand]];

if (Ajv) {
  const AjvClass = Ajv.default || Ajv;
  const ajv = new AjvClass({ allErrors: false });
  const check = ajv.compile({
    type: 'object',
    required: ['t'],
    properties: {
      t: {
        type: 'array',
        items: {
          type: 'object',
          required: ['id', 'name', 'price', 'active', 'created'],
          properties: {
            id: { type: 'number' },
            name: { type: 'string' },
            price: { type: 'number' },
            active: { type: 'boolean' },
            created: { type: 'string', pattern: RFC3339.source },
          },
        },
      },
    },
  });
  validators.push(['ajv', (doc) => { if (!check(doc)) throw new TypeError(ajv.errorsText(check.errors)); return doc; }]);
}

if (zod) {
  const z = zod.z || zod;
  const schema = z.object({
    t: z.array(z.object({
      id: z.number(), name: z.string(), price: z.number(), active: z.boolean(), created: z.string().regex(RFC3339),
    })),
  });
  validators.push(['zod', (doc) => schema.parse(doc)]);
}

const missing = [!Ajv && 'ajv', !zod && 'zod'].filter(Boolean);
console.log(`Mode: ${DION.isNativeAvailable() ? 'native' : 'JavaScript only'}. Validators: ${validators.map((v) => v[0]).join(', ')}` +
  (missing.length ? ` (without ${missing.join(' and ')}: npm i -D ${missing.join(' ')})` : ''));
console.log('');
console.log('| rows | DION.parseDocument (typed) | ' + validators.map(([n]) => `JSON.parse + ${n} | DION/JSON`).join(' | ') + ' |');
console.log('|---|---|' + validators.map(() => '---|---|').join(''));

for (const n of [100, 1000, 10000]) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    rows.push({
      id: i + 1,
      name: `${NAMES[i % 5]} ${i}`,
      price: Math.round((Math.sin(i) * 100 + 200) * 100) / 100,
      active: i % 3 !== 0,
      created: `2026-0${1 + (i % 9)}-1${i % 10}T10:00:00Z`,
    });
  }
  const json = JSON.stringify({ t: rows });
  const dion = DION.stringify({ metadata: {}, data: { t: rows } });

  // Sanity: both paths deliver the same data.
  const a = JSON.stringify(DION.parseDocument(dion).data);
  for (const [name, validate] of validators) {
    if (JSON.stringify(validate(JSON.parse(json))) !== a) throw new Error(`${name}: different data`);
  }

  const tDion = bench(() => DION.parseDocument(dion));
  const cols = validators.map(([, validate]) => {
    const t = bench(() => validate(JSON.parse(json)));
    return `${t.toFixed(3)} ms | **${(tDion / t).toFixed(2)}x**`;
  });
  console.log(`| ${n} | ${tDion.toFixed(3)} ms | ${cols.join(' | ')} |`);
}
