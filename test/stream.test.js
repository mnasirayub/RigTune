import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { streamChat } from '../src/stream.js';

async function withServer(handler, use) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try { return await use(`http://127.0.0.1:${server.address().port}`); } finally { server.closeAllConnections(); server.close(); }
}

test('joins streamed pieces, even when one event is split between two packets', async () => {
  const event = (o) => `data: ${JSON.stringify(o)}\n\n`;
  const all = event({ choices: [{ delta: { content: 'Sal' } }] }) + event({ choices: [{ delta: { content: 'aam' } }] })
    + event({ choices: [{ delta: {}, finish_reason: 'stop' }], timings: { predicted_n: 2, predicted_per_second: 9 } }) + 'data: [DONE]\n\n';
  const pieces = [];
  const reply = await withServer((req, res) => { res.write(all.slice(0, 30)); setTimeout(() => res.end(all.slice(30)), 20); },
    (url) => streamChat(url, [], (t) => pieces.push(t)));
  assert.deepEqual(pieces, ['Sal', 'aam']);
  assert.deepEqual(reply, { text: 'Salaam', tokens: 2, finish: 'stop', tokensPerSecond: 9 });
});

test('reports an engine error, and a connection that ends too early', async () => {
  await assert.rejects(withServer((q, res) => { res.statusCode = 500; res.end('boom'); }, (u) => streamChat(u, [])), /500[\s\S]*boom/);
  await assert.rejects(withServer((q, res) => res.end('data: {"choices":[{"delta":{"content":"x"}}]}\n\n'), (u) => streamChat(u, [])), /stopped/i);
});

test('says plainly that the engine is gone when it cannot be reached', async () => {
  await assert.rejects(streamChat('http://127.0.0.1:1', []), /engine/i);
});
