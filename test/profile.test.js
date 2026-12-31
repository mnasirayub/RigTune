import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { saveProfile, loadProfile } from '../src/profile.js';
import { tempDir } from './helpers.js';

const hw = { cpu: 'i7', ramBytes: 1, gpu: { name: 'RTX' } };

function setup() {
  const dir = tempDir();
  const model = path.join(dir, 'm.gguf');
  fs.writeFileSync(model, 'weights');
  saveProfile({ dir, modelPath: model, hw, context: 4096, profile: { settings: { batch: 2048 } } });
  return { dir, modelPath: model };
}

test('a saved profile comes back for the same model, machine and context', () => {
  const s = setup();
  assert.deepEqual(loadProfile({ ...s, hw, context: 4096 }).settings, { batch: 2048 });
});

test('a different GPU or context needs its own profile', () => {
  const s = setup();
  assert.equal(loadProfile({ ...s, hw: { ...hw, gpu: null }, context: 4096 }), null);
  assert.equal(loadProfile({ ...s, hw, context: 8192 }), null);
});

test('a replaced model file does not reuse the old profile', () => {
  const s = setup();
  fs.writeFileSync(s.modelPath, 'different weights');
  assert.equal(loadProfile({ ...s, hw, context: 4096 }), null);
});

test('profiles from an older tuner are measured again', () => {
  const s = setup();
  assert.equal(loadProfile({ ...s, hw, context: 4096, version: 'next' }), null);
});

test('a damaged profile is ignored instead of crashing the tool', () => {
  const s = setup();
  const file = path.join(s.dir, fs.readdirSync(s.dir).find((f) => f.endsWith('.json')));
  for (const text of ['{}', 'null', '{"settings":']) {
    fs.writeFileSync(file, text);
    assert.equal(loadProfile({ ...s, hw, context: 4096 }), null);
  }
});
