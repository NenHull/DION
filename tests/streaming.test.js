'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const DION = require('../src');
const { ERROR_CODES } = require('../src/core/errors');

const INPUT = '@Stream[metrics] $host | #latency | ?healthy\napi-1 | 12.5 | 1\napi-2 | 0 | 0\n';
const EXPECTED = [
  { stream: 'metrics', data: { host: 'api-1', latency: 12.5, healthy: true } },
  { stream: 'metrics', data: { host: 'api-2', latency: 0, healthy: false } },
];

async function parseChunks(chunks, options) {
  const parser = DION.createStreamParser(options);
  const values = [];
  parser.on('data', (value) => values.push(JSON.parse(JSON.stringify(value))));
  for (const chunk of chunks) parser.write(chunk);
  parser.end();
  await once(parser, 'end');
  return values;
}

test('streaming rebuilds the events for any chunk split', async () => {
  for (let split = 1; split < INPUT.length; split++) {
    assert.deepEqual(await parseChunks([INPUT.slice(0, split), INPUT.slice(split)]), EXPECTED, `split ${split}`);
  }
});

test('streaming accepts Buffer and applies buffer limits', async () => {
  assert.deepEqual(await parseChunks([Buffer.from(INPUT)]), EXPECTED);
  const parser = DION.createStreamParser({ maxBufferBytes: 8 });
  const error = once(parser, 'error');
  parser.write('no-line-break');
  assert.equal((await error)[0].code, ERROR_CODES.LIMIT_DOCUMENT_SIZE);
});

test('streaming: a one-column stream emits its rows and another directive ends it', async () => {
  const values = await parseChunks(['@Stream[logs] $message\nhello\nworld\n@Struct[x]\nnot | a row\n']);
  assert.deepEqual(values, [
    { stream: 'logs', data: { message: 'hello' } },
    { stream: 'logs', data: { message: 'world' } },
  ]);
});
