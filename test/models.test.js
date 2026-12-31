import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { defaultOllamaDir, listOllamaModels, resolveModel } from '../src/models.js';
import { tempDir, writeGguf } from './helpers.js';

function fakeOllama() {
  const root = tempDir();
  const dir = path.join(root, 'manifests', 'registry.ollama.ai', 'library', 'tiny');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(root, 'blobs'));
  const blob = writeGguf(path.join(root, 'blobs', 'sha256-abc'), { meta: {}, tensors: [] });
  fs.writeFileSync(path.join(dir, 'latest'), JSON.stringify({
    layers: [
      { mediaType: 'application/vnd.ollama.image.license', digest: 'sha256:zzz', size: 1 },
      { mediaType: 'application/vnd.ollama.image.model', digest: 'sha256:abc', size: 24 },
    ],
  }));
  return { root, blob };
}

test('resolves an Ollama name to its weights blob, defaulting to :latest', () => {
  const { root, blob } = fakeOllama();
  assert.equal(resolveModel('tiny', { ollamaDir: root }).path, blob);
  assert.equal(resolveModel('tiny:latest', { ollamaDir: root }).path, blob);
});

test('resolves a plain file path', () => {
  const file = writeGguf(path.join(tempDir(), 'my.gguf'), { meta: {}, tensors: [] });
  const m = resolveModel(file, { ollamaDir: tempDir() });
  assert.equal(m.path, file);
  assert.equal(m.name, 'my');
});

test('lists Ollama models by name', () => {
  const { root, blob } = fakeOllama();
  assert.deepEqual(listOllamaModels(root), [{ name: 'tiny:latest', path: blob, bytes: 24 }]);
});

test('explains how to convert a safetensors model', () => {
  const file = path.join(tempDir(), 'model.safetensors');
  fs.writeFileSync(file, 'x');
  assert.throws(() => resolveModel(file, { ollamaDir: tempDir() }), /convert/i);
});

test('an unknown name lists what is available', () => {
  const { root } = fakeOllama();
  assert.throws(() => resolveModel('nope', { ollamaDir: root }), /nope[\s\S]*tiny:latest/);
});

test('finds the draft model that ships with an Ollama model', () => {
  const { root } = fakeOllama();
  const manifest = path.join(root, 'manifests', 'registry.ollama.ai', 'library', 'tiny', 'latest');
  const json = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  json.layers.push({ mediaType: 'application/vnd.ollama.image.draft', digest: 'sha256:def', size: 9 });
  fs.writeFileSync(manifest, JSON.stringify(json));
  assert.equal(resolveModel('tiny', { ollamaDir: root }).draftPath, path.join(root, 'blobs', 'sha256-def'));
});

test('on Linux, finds the models of an Ollama that runs as a system service', () => {
  const service = fakeOllama().root;
  const home = tempDir();
  const find = (platform) => defaultOllamaDir({ env: {}, platform, home, service });
  assert.equal(find('linux'), service);
  assert.equal(find('win32'), path.join(home, '.ollama', 'models'));
  fs.mkdirSync(path.join(home, '.ollama', 'models', 'manifests'), { recursive: true });
  assert.equal(find('linux'), path.join(home, '.ollama', 'models'));
  assert.equal(defaultOllamaDir({ env: { OLLAMA_MODELS: 'mine' }, platform: 'linux', home, service }), 'mine');
});

test('names the parts of a customised Ollama model that RigTune leaves out', () => {
  const { root } = fakeOllama();
  const manifest = path.join(root, 'manifests', 'registry.ollama.ai', 'library', 'tiny', 'latest');
  const json = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  json.layers.push({ mediaType: 'application/vnd.ollama.image.adapter', digest: 'sha256:a', size: 9 });
  json.layers.push({ mediaType: 'application/vnd.ollama.image.system', digest: 'sha256:b', size: 9 });
  fs.writeFileSync(manifest, JSON.stringify(json));
  assert.deepEqual(resolveModel('tiny', { ollamaDir: root }).ignored, ['adapter', 'system prompt']);
});
