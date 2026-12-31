import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { chat } from '../src/chat.js';

const typed = (text) => { const s = new PassThrough(); s.end(text); return s; };

test('answers every piped line even though input ends before the first reply', async () => {
  const asked = [];
  await chat({
    input: typed('one\ntwo\n'),
    output: new PassThrough().resume(),
    reply: async (messages) => { asked.push(messages.at(-1).content); await sleep(20); return 'ok'; },
  });
  assert.deepEqual(asked, ['one', 'two']);
});

test('sends the earlier conversation along, and /exit stops', async () => {
  const seen = [];
  await chat({
    input: typed('one\ntwo\n/exit\nthree\n'),
    output: new PassThrough().resume(),
    reply: async (messages) => { seen.push(messages.length); return 'ok'; },
  });
  assert.deepEqual(seen, [1, 3]);
});

test('an error in one reply does not end the chat, and /clear forgets the conversation', async () => {
  const seen = [];
  const output = new PassThrough();
  let printed = '';
  output.on('data', (d) => { printed += d; });
  await chat({
    input: typed('one\nbad\ntwo\n/clear\nthree\n'), output,
    reply: async (messages) => {
      if (messages.at(-1).content === 'bad') throw new Error('context is full');
      seen.push(messages.map((m) => m.content).join());
      return 'ok';
    },
  });
  assert.deepEqual(seen, ['one', 'one,ok,two', 'three']);
  assert.match(printed, /context is full/);
});

test('Ctrl+C leaves at once, also while a reply is being written', async () => {
  const input = new PassThrough();
  const output = Object.assign(new PassThrough().resume(), { isTTY: true });
  let interrupted;
  const stopped = new Promise((resolve) => { interrupted = resolve; });
  let finish;
  const running = chat({ input, output, onInterrupt: interrupted, reply: () => new Promise((r) => { finish = r; }) });
  input.write('hello\r');
  await sleep(50);
  input.write('\x03');
  assert.equal(await Promise.race([stopped.then(() => 'left'), sleep(1000).then(() => 'still running')]), 'left');
  finish('ok');
  input.end();
  await running;
});

test('ends the chat when the engine itself is gone', async () => {
  const fatal = Object.assign(new Error('engine gone'), { fatal: true });
  await assert.rejects(chat({ input: typed('one\ntwo\n'), output: new PassThrough().resume(), reply: async () => { throw fatal; } }), /engine gone/);
});
