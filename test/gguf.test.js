import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readGguf, readModel, describeModel } from '../src/gguf.js';
import { tempDir, writeGguf } from './helpers.js';

const moe = {
  meta: {
    'general.architecture': 'qwen35moe',
    'qwen35moe.block_count': 2,
    'qwen35moe.context_length': 4096,
    'qwen35moe.expert_count': 8,
    'tokenizer.ggml.tokens': Array.from({ length: 5000 }, (_, i) => `token-${i}`),
  },
  tensors: [
    ['token_embd.weight', [256, 10], 0],
    ['blk.0.ffn_up_exps.weight', [256, 4, 8], 12],
    ['blk.1.ffn_up_exps.weight', [256, 4, 8], 12],
    ['blk.0.attn_q.weight', [256, 4], 1],
    ['mtp.norm.weight', [256], 0],
  ],
};

test('reads metadata that sits after a token list larger than one read chunk', () => {
  const file = writeGguf(path.join(tempDir(), 'm.gguf'), moe);
  const g = readGguf(file, { chunkSize: 1024 });
  assert.equal(g.meta['general.architecture'], 'qwen35moe');
  assert.equal(g.tensors.length, 5);
});

test('computes tensor bytes for float and block-quantised types', () => {
  const g = readGguf(writeGguf(path.join(tempDir(), 'm.gguf'), moe));
  const size = Object.fromEntries(g.tensors.map((t) => [t.name, t.bytes]));
  assert.equal(size['token_embd.weight'], 256 * 10 * 4);
  assert.equal(size['blk.0.attn_q.weight'], 256 * 4 * 2);
  assert.equal(size['blk.0.ffn_up_exps.weight'], (256 * 4 * 8 / 256) * 144);
});

test('describes layers, expert weight and built-in draft layer', () => {
  const m = describeModel(readGguf(writeGguf(path.join(tempDir(), 'm.gguf'), moe)));
  assert.equal(m.arch, 'qwen35moe');
  assert.equal(m.layers, 2);
  assert.equal(m.contextLength, 4096);
  assert.equal(m.isMoe, true);
  assert.equal(m.expertBytes, 2 * 32 * 144);
  assert.equal(m.hasMtp, true);
  assert.equal(m.expertBits, 4.5);
});

test('a dense model is not reported as MoE and has no draft layer', () => {
  const file = writeGguf(path.join(tempDir(), 'd.gguf'), {
    meta: { 'general.architecture': 'llama', 'llama.block_count': 1 },
    tensors: [['blk.0.attn_q.weight', [256, 4], 1]],
  });
  const m = describeModel(readGguf(file));
  assert.equal(m.isMoe, false);
  assert.equal(m.hasMtp, false);
});

test('rejects a file that is not GGUF with a readable message', () => {
  const file = path.join(tempDir(), 'x.gguf');
  fs.writeFileSync(file, 'PK\x03\x04 not a model at all');
  assert.throws(() => readGguf(file), /not a GGUF file/i);
});

test('reports a truncated download instead of crashing', () => {
  const dir = tempDir();
  const whole = fs.readFileSync(writeGguf(path.join(dir, 'a.gguf'), moe));
  const cut = path.join(dir, 'b.gguf');
  fs.writeFileSync(cut, whole.subarray(0, 900));
  assert.throws(() => readGguf(cut), /truncated|incomplete/i);
});

test('counts big per-layer tables separately, because the engine can read them from disk', () => {
  const file = writeGguf(path.join(tempDir(), 'p.gguf'), {
    meta: { 'general.architecture': 'x' },
    tensors: [['per_layer_token_embd.weight', [256, 40_000_000], 12], ['token_embd.weight', [256, 10], 0]],
  });
  assert.equal(describeModel(readGguf(file)).lazyBytes, 40_000_000 * 144);
});

test('adds up a model that comes in several files, whichever part is named', () => {
  const dir = tempDir();
  const part = (n, tensors) => writeGguf(path.join(dir, `big-0000${n}-of-00002.gguf`), {
    meta: n === 1 ? { 'general.architecture': 'llama', 'llama.block_count': 2 } : {}, tensors,
  });
  const first = part(1, [['blk.0.a.weight', [256, 4], 1]]);
  const second = part(2, [['blk.1.a.weight', [256, 4], 1]]);
  const model = readModel(second);
  assert.equal(model.path, first);
  assert.equal(model.info.weightBytes, 2 * 256 * 4 * 2);
  assert.equal(model.info.layers, 2);
  fs.rmSync(second);
  assert.throws(() => readModel(first), /00002-of-00002.*missing/);
});

test('recognises embedding models, which cannot chat', () => {
  const file = writeGguf(path.join(tempDir(), 'e.gguf'), { meta: { 'general.architecture': 'bert', 'bert.pooling_type': 1 } });
  assert.equal(readModel(file).info.isEmbedding, true);
});

test('strips control characters from names in the file, so they cannot drive the terminal', () => {
  const file = writeGguf(path.join(tempDir(), 'c.gguf'), { meta: { 'general.architecture': 'a\u001b[2Jb' } });
  assert.equal(readModel(file).info.arch, 'a[2Jb');
});
