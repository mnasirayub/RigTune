import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempDir, writeGguf } from './helpers.js';

const bin = fileURLToPath(new URL('../bin/rigtune.js', import.meta.url));
const rigtune = (...args) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env: { ...process.env, OLLAMA_MODELS: tempDir() } });

test('help lists every command', () => {
  const r = rigtune('--help');
  assert.equal(r.status, 0);
  for (const c of ['list', 'info', 'tune', 'run', 'serve', 'compare', 'shrink', 'check', 'recommend']) assert.match(r.stdout, new RegExp(`rigtune ${c}`));
});

test('a bad --for-ram is refused', () => {
  assert.match(rigtune('shrink', 'x', '--for-ram', 'lots').stderr, /--for-ram/);
});

test('info describes a model file', () => {
  const file = writeGguf(path.join(tempDir(), 'x.gguf'), {
    meta: { 'general.architecture': 'llama', 'llama.block_count': 1 }, tensors: [['blk.0.attn_q.weight', [256, 4], 1]],
  });
  const r = rigtune('info', file);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /llama/);
});

test('a bad model name exits 1 with one line and no stack trace', () => {
  const r = rigtune('info', 'missing-model');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /missing-model/);
  assert.doesNotMatch(r.stderr, /at .*\.js:\d+/);
});

test('an unknown command or a bad context size is refused', () => {
  assert.equal(rigtune('frobnicate').status, 1);
  assert.match(rigtune('tune', 'x', '--ctx', 'big').stderr, /--ctx/);
});

test('recommend works without naming a model', () => {
  const r = rigtune('recommend');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /ollama pull|No model/);
});

test('--no-gpu hides the graphics card', () => {
  const file = writeGguf(path.join(tempDir(), 'x.gguf'), { meta: { 'general.architecture': 'llama' }, tensors: [['a', [256, 4], 1]] });
  assert.match(rigtune('info', file, '--no-gpu').stdout, /runs on the CPU/);
});

test('compare refuses a plain file before the long measuring starts, and says what to do', () => {
  const file = writeGguf(path.join(tempDir(), 'x.gguf'), { meta: { 'general.architecture': 'llama' }, tensors: [['a', [256, 4], 1]] });
  const r = rigtune('compare', file);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--with/);
});
