import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { engineEnv, findEngine, hasNeededFlags, installedDir, pickBuild, startProblem, unpackEngine } from '../src/engine.js';
import { tempDir } from './helpers.js';

const usable = () => true;
const exe = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';

function fakeInstall(...backends) {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, exe), '');
  for (const [folder, file] of backends) {
    fs.mkdirSync(path.join(dir, folder));
    fs.writeFileSync(path.join(dir, folder, file), '');
  }
  return dir;
}

test('uses the CUDA backend folder for an NVIDIA GPU', () => {
  const dir = fakeInstall(['cuda_v12', 'ggml-cuda.dll'], ['cuda_v13', 'ggml-cuda.dll'], ['vulkan', 'ggml-vulkan.dll']);
  const e = findEngine({ gpu: { vendor: 'nvidia' }, searchDirs: [dir], usable });
  assert.equal(e.exe, path.join(dir, exe));
  assert.equal(e.backendFile, path.join(dir, 'cuda_v13', 'ggml-cuda.dll'));
});

test('falls back to Vulkan for other GPUs and to plain CPU without one', () => {
  const dir = fakeInstall(['cuda_v13', 'ggml-cuda.dll'], ['vulkan', 'ggml-vulkan.dll']);
  assert.equal(findEngine({ gpu: { vendor: 'amd' }, searchDirs: [dir], usable }).backendFile, path.join(dir, 'vulkan', 'ggml-vulkan.dll'));
  assert.equal(findEngine({ gpu: null, searchDirs: [dir], usable }).backendFile, null);
});

test('returns null when no engine is installed', () => {
  assert.equal(findEngine({ gpu: null, searchDirs: [tempDir()], usable }), null);
});

test('puts engine and backend folders on the library path whatever its casing', () => {
  const env = engineEnv({ exe: path.join('E', 'x.exe'), backendFile: path.join('E', 'cuda', 'g.dll') }, { Path: 'old' });
  assert.equal(env.Path, ['E', path.join('E', 'cuda'), 'old'].join(path.delimiter));
  assert.equal(env.GGML_BACKEND_PATH, path.join('E', 'cuda', 'g.dll'));
});

test('picks a pinned download with its own checksum for each machine', () => {
  const name = (platform, arch, gpu) => pickBuild({ platform, arch, gpu })?.name;
  assert.match(name('win32', 'x64', null), /win-cpu-x64\.zip$/);
  assert.match(name('win32', 'x64', { vendor: 'nvidia' }), /win-vulkan-x64\.zip$/);
  assert.match(name('linux', 'x64', null), /ubuntu-x64\.tar\.gz$/);
  assert.match(name('linux', 'arm64', { vendor: 'amd' }), /ubuntu-vulkan-arm64\.tar\.gz$/);
  assert.match(name('darwin', 'arm64', { vendor: 'apple' }), /macos-arm64\.tar\.gz$/);
  assert.equal(name('darwin', 'x64', null), undefined);
  assert.match(pickBuild({ platform: 'linux', arch: 'x64', gpu: null }).sha256, /^[0-9a-f]{64}$/);
});

test('explains a Windows security block and points to a signed engine', () => {
  assert.match(startProblem(0xC0E90002), /Windows[\s\S]*Ollama/);
  assert.match(startProblem(1), /code 1/);
  assert.equal(startProblem(0), null);
});

test('marks the engine as CPU-only when there is no graphics card to use', () => {
  const dir = fakeInstall();
  assert.equal(findEngine({ gpu: null, searchDirs: [dir], usable }).cpuOnly, true);
  assert.equal(findEngine({ gpu: { vendor: 'amd' }, searchDirs: [dir], usable }).cpuOnly, false);
});

test('passes over an engine that is too old or does not start', () => {
  const [old, good] = [fakeInstall(), fakeInstall()];
  const found = findEngine({ gpu: null, searchDirs: [old, good], usable: (e) => e.exe.startsWith(good) });
  assert.equal(path.dirname(found.exe), good);
  assert.equal(hasNeededFlags({ exe: process.execPath, backendFile: null }), false);
});

test('keeps CPU and graphics card downloads apart, so one --no-gpu run does not slow down later ones', { skip: process.platform === 'darwin' }, () => {
  assert.notEqual(installedDir(null), installedDir({ vendor: 'amd' }));
});

test('a download that does not unpack or start leaves nothing behind', () => {
  const dir = path.join(tempDir(), 'engine');
  assert.throws(() => unpackEngine({ data: Buffer.from('not an archive'), name: 'x.tar.gz', dir, gpu: null }), /unpack/i);
  assert.equal(fs.existsSync(dir), false);
  assert.deepEqual(fs.readdirSync(path.dirname(dir)), []);
});
