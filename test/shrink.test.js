import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { planShrink, tensorTypes } from '../src/shrink.js';
import { tempDir } from './helpers.js';

const GB = 1024 ** 3;
const q4Moe = { isMoe: true, weightBytes: 22 * GB, expertBytes: 19 * GB, expertBits: 4.8 };
const out = () => path.join(tempDir(), 'small.gguf');

test('estimates the new size from the expert weights alone', () => {
  const plan = planShrink(q4Moe, { out: out(), freeBytes: 100 * GB });
  assert.ok(plan.estimatedBytes > 15 * GB && plan.estimatedBytes < 18 * GB);
});

test('refuses models it cannot shrink usefully', () => {
  assert.throws(() => planShrink({ ...q4Moe, isMoe: false }, { out: out(), freeBytes: 100 * GB }), /smaller quant/i);
  assert.throws(() => planShrink({ ...q4Moe, expertBits: 3.4 }, { out: out(), freeBytes: 100 * GB }), /already/i);
});

test('refuses when the disk is too full', () => {
  assert.throws(() => planShrink(q4Moe, { out: out(), freeBytes: 5 * GB }), /free/i);
});

test('never overwrites an existing file', () => {
  const file = out();
  fs.writeFileSync(file, 'mine');
  assert.throws(() => planShrink(q4Moe, { out: file, freeBytes: 100 * GB }), /already exists/i);
});

test('picks 3-bit when it fits the target PC and 2-bit when only that fits', () => {
  const qwen = { isMoe: true, weightBytes: 21.4 * GB, expertBytes: 19.5 * GB, expertBits: 4.8 };
  const plan = (ramGb) => planShrink(qwen, { out: out(), freeBytes: 100 * GB, target: { ramBytes: ramGb * GB, vramBytes: 8 * GB } });
  assert.equal(plan(16).type, 'q3_K');
  assert.equal(plan(12).type, 'q2_K');
});

test('says so when even 2-bit cannot fit, instead of writing a useless file', () => {
  const huge = { isMoe: true, weightBytes: 155 * GB, expertBytes: 149 * GB, expertBits: 4.5 };
  assert.throws(() => planShrink(huge, { out: out(), freeBytes: 900 * GB, target: { ramBytes: 12 * GB, vramBytes: 8 * GB } }), /does not fit/i);
});

test('shrinks experts only: every other tensor keeps the type it has', () => {
  const t = (name, type, dims = [256, 4]) => ({ name, type, dims });
  const list = tensorTypes([
    t('blk.0.attn_q.weight', 8), t('output.weight', 1), t('blk.0.ffn_up_exps.weight', 8), t('blk.1.ffn_up_exps.weight', 10), t('blk.0.norm.weight', 0, [256]),
  ], 'q3_K');
  assert.deepEqual(list, [
    '^blk\\.0\\.attn_q\\.weight$=q8_0', '^output\\.weight$=f16',
    '^blk\\.0\\.ffn_up_exps\\.weight$=q3_K', '^blk\\.1\\.ffn_up_exps\\.weight$=q2_K',
  ]);
  assert.throws(() => tensorTypes([t('a', 999)], 'q3_K'), /type 999/);
});

test('covers the draft layer under the name the engine gives it: the next block', () => {
  const t = (name, type) => ({ name, type, dims: [256, 4] });
  const list = tensorTypes([t('blk.0.a.weight', 8), t('blk.1.a.weight', 8), t('mtp.layers.0.attn_q.weight', 8), t('mtp.layers.0.ffn_up_exps.weight', 8), t('mtp.fc.weight', 8)], 'q3_K');
  for (const rule of ['^blk\\.2\\.attn_q\\.weight$=q8_0', '^blk\\.2\\.ffn_up_exps\\.weight$=q3_K', '^blk\\.2\\.nextn\\.eh_proj\\.weight$=q8_0']) assert.ok(list.includes(rule), rule);
});
