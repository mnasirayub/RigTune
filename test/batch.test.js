import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { batchSettings, prepareOutput, readPrompts, runBatch } from '../src/batch.js';
import { tempDir } from './helpers.js';

const lines = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('reads one prompt per line and ignores blank lines', () => {
  const file = path.join(tempDir(), 'p.txt');
  fs.writeFileSync(file, '\uFEFFone\r\n\r\n  two \n');
  assert.deepEqual(readPrompts(file), ['one', 'two']);
});

test('refuses an empty prompt file', () => {
  const file = path.join(tempDir(), 'p.txt');
  fs.writeFileSync(file, '\n');
  assert.throws(() => readPrompts(file), /no prompts/i);
});

test('keeps the asked number of prompts running and counts every token', async () => {
  const out = path.join(tempDir(), 'a.jsonl');
  let running = 0;
  let peak = 0;
  const result = await runBatch({
    prompts: ['a', 'b', 'c', 'd', 'e'], out, model: 'm', parallel: 2,
    ask: async (p) => { peak = Math.max(peak, ++running); await sleep(5); running--; return { answer: p.toUpperCase(), tokens: 10 }; },
  });
  assert.equal(peak, 2);
  assert.equal(result.tokens, 50);
  assert.deepEqual(lines(out).map((l) => l.answer).sort(), ['A', 'B', 'C', 'D', 'E']);
});

test('a second run continues where the first stopped, even after a half-written line', async () => {
  const out = path.join(tempDir(), 'a.jsonl');
  fs.writeFileSync(out, '{"index":0,"model":"m","prompt":"a","answer":"kept"}\n{"index":1,"pro');
  const asked = [];
  await runBatch({ prompts: ['a', 'b'], out, model: 'm', parallel: 2, ask: async (p) => { asked.push(p); return { answer: 'new', tokens: 1 }; } });
  assert.deepEqual(asked, ['b']);
  assert.ok(fs.readFileSync(out, 'utf8').includes('{"index":1,"model":"m","prompt":"b"'));
  assert.equal(fs.readFileSync(out, 'utf8').split('\n')[0], '{"index":0,"model":"m","prompt":"a","answer":"kept"}');
});

test('one failing prompt does not stop the others and is retried next time', async () => {
  const out = path.join(tempDir(), 'a.jsonl');
  const result = await runBatch({
    prompts: ['bad', 'good'], out, model: 'm', parallel: 1,
    ask: async (p) => { if (p === 'bad') throw new Error('timeout'); return { answer: 'ok', tokens: 1 }; },
  });
  assert.equal(result.failed.length, 1);
  assert.deepEqual(lines(out).map((l) => l.prompt), ['good']);
});

test('gives each parallel prompt the full context, and drops the draft model', () => {
  const s = batchSettings({ context: 4096, batch: 2048, expertCacheMiB: 5000, draft: 1, draftModel: 'x' }, 4);
  assert.equal(s.context, 16384);
  assert.equal(s.parallel, 4);
  assert.ok(s.expertCacheMiB < 5000);
  assert.equal(s.draft, undefined);
});

test('asks again when the model is another one, and says which model gave each answer', async () => {
  const out = path.join(tempDir(), 'a.jsonl');
  const run = (model) => runBatch({ prompts: ['a'], out, model, parallel: 1, ask: async () => ({ answer: model, tokens: 1 }) });
  await run('big');
  assert.equal((await run('small')).answered, 1);
  assert.equal((await run('small')).skipped, 1);
  assert.deepEqual(lines(out).map((l) => [l.model, l.answer]), [['big', 'big'], ['small', 'small']]);
});

test('makes the folder for the answers, and refuses a place it cannot write to', () => {
  const dir = tempDir();
  const out = path.join(dir, 'new', 'a.jsonl');
  prepareOutput(out);
  assert.ok(fs.existsSync(out));
  assert.throws(() => prepareOutput(dir), /cannot be written/);
});

test('stops at once when answers can no longer be saved', async () => {
  let asked = 0;
  const run = runBatch({
    prompts: ['a', 'b', 'c'], out: path.join(tempDir(), 'missing', 'a.jsonl'), model: 'm', parallel: 1,
    ask: async () => { asked += 1; return { answer: 'x', tokens: 1 }; },
  });
  await assert.rejects(run, /ENOENT/);
  assert.equal(asked, 1);
});
