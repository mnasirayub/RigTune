import test from 'node:test';
import assert from 'node:assert/strict';
import { recommend } from '../src/recommend.js';

const GB = 1024 ** 3;
const pc = (ramGb, vramGb = 0) => ({ ramBytes: ramGb * GB, gpu: vramGb ? { totalMiB: vramGb * 1024 } : null });
const names = (hw) => recommend(hw).map((m) => m.name);

test('suggests smaller models for smaller PCs', () => {
  assert.equal(names(pc(4))[0], 'qwen3.5:0.8b-q8_0');
  assert.equal(names(pc(8))[0], 'qwen3.5:4b-q4_K_M');
});

test('without a GPU, stays with models a CPU can run at reading speed even when RAM is plentiful', () => {
  assert.ok(recommend(pc(64)).every((m) => m.gb < 5 || m.moe));
});

test('a graphics card allows a bigger dense model', () => {
  assert.ok(names(pc(8, 8)).includes('qwen3.5:9b-q4_K_M'));
  assert.ok(!names(pc(8)).includes('qwen3.5:9b-q4_K_M'));
});

test('offers the 35B model only where its shrunk copy fits', () => {
  assert.ok(names(pc(12, 8)).includes('qwen3.6:latest'));
  assert.ok(!names(pc(8, 4)).includes('qwen3.6:latest'));
});

test('says nothing fits rather than suggesting something that will not run', () => {
  assert.deepEqual(names(pc(2)), []);
});
