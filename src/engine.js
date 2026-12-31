import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { trackFile } from './processes.js';

const EXE = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';

// One tested build with its checksums, so a later release cannot break or replace what users download.
// To move to a newer build, change the tag and copy each asset's digest from its GitHub release.
const BUILD = 'b13833';
const DOWNLOADS = `https://github.com/ggml-org/llama.cpp/releases/download/${BUILD}`;
const CHECKSUMS = {
  'macos-arm64.tar.gz': '2547c2bb493cb1bf3488412c5a8e8d0ed6acc32908040e8d41560f6e477ac08d',
  'ubuntu-arm64.tar.gz': 'd6d98856d7c14b41d8952c8d5df5b871be1f03c7a23a442abb43254916284483',
  'ubuntu-vulkan-arm64.tar.gz': '1768ecccfce3966d2dc2c0a18caa5ed61ebe6829f25e97e97a0510496e65e7ce',
  'ubuntu-vulkan-x64.tar.gz': 'b3d43f8e7dcee8d7731c7de9540c7a9ade73b1ebc26f75d0d0d0e1d17045b56e',
  'ubuntu-x64.tar.gz': '09b8a06413d95152a3b3bdc502b8ed68c91cbf9a54d98b652e225f7edeefa619',
  'win-cpu-arm64.zip': '77bc6c944bc30d7f252ff68cc064e7db4710c80b653188bf498a3f7f7d9b98ec',
  'win-cpu-x64.zip': 'b86e7b5691e792a8ea4686eb2039edab8cb44b50ae84700313e3fd9f7242becf',
  'win-vulkan-arm64.zip': 'a80716f672a816659ae8c654de3784cb1b40c1b8e74a07869e4a011e79584420',
  'win-vulkan-x64.zip': '221487da2935036c39490834dce89d7c0382c9289fd61bfd08d33a2dc9a90b44',
};

export const engineHome = () => path.join(os.homedir(), '.rigtune', 'engine');

/** One folder per build: a CPU-only build must never be picked up for a PC with a graphics card. */
export function installedDir(gpu) {
  const build = pickBuild({ platform: process.platform, arch: process.arch, gpu });
  return build && path.join(engineHome(), build.name.replace(/\.(zip|tar\.gz)$/, ''));
}

function defaultSearchDirs(gpu) {
  const dirs = [];
  if (process.env.RIGTUNE_ENGINE_DIR) dirs.push(process.env.RIGTUNE_ENGINE_DIR);
  if (process.env.LOCALAPPDATA) dirs.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Ollama', 'lib', 'ollama'));
  dirs.push('/usr/local/lib/ollama', '/usr/lib/ollama', '/Applications/Ollama.app/Contents/Resources');
  const own = installedDir(gpu);
  if (own) dirs.push(own);
  dirs.push(...(process.env.PATH ?? process.env.Path ?? '').split(path.delimiter).filter(Boolean));
  return dirs;
}

/** Newest backend in subfolders such as cuda_v13/ or vulkan/. */
function backendIn(dir, kind) {
  const folders = fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.startsWith(kind))
    .map((e) => e.name)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const folder of folders) {
    const file = fs.readdirSync(path.join(dir, folder)).find((f) => new RegExp(`ggml-${kind}\\.(dll|so)$`).test(f));
    if (file) return path.join(dir, folder, file);
  }
  return null;
}

// The settings RigTune works with. Without them an older llama.cpp stops with "invalid argument".
const NEEDED_FLAGS = ['--cors-origins', '--no-slots', '--load-mode', '--fit-target', '--cache-ram', '--device'];

export function hasNeededFlags(engine) {
  const { status, stdout, stderr } = spawnSync(engine.exe, ['--help'],
    { env: engineEnv(engine), encoding: 'utf8', timeout: 30_000, windowsHide: true });
  return status === 0 && NEEDED_FLAGS.every((flag) => `${stdout}${stderr}`.includes(flag));
}

/** The first engine that starts and is recent enough. */
export function findEngine({ gpu, searchDirs = defaultSearchDirs(gpu), usable = hasNeededFlags }) {
  for (const dir of searchDirs) {
    const exe = path.join(dir, EXE);
    if (!fs.existsSync(exe)) continue;
    let backendFile = null;
    if (gpu?.vendor === 'nvidia') backendFile = backendIn(dir, 'cuda');
    if (gpu && !backendFile) backendFile = backendIn(dir, 'vulkan');
    const engine = { exe, backendFile, cpuOnly: !gpu };
    if (usable(engine)) return engine;
  }
  return null;
}

export function engineEnv(engine, base = process.env) {
  const env = { ...base };
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  const dirs = [path.dirname(engine.exe)];
  if (engine.backendFile) {
    dirs.push(path.dirname(engine.backendFile));
    env.GGML_BACKEND_PATH = engine.backendFile;
  }
  env[key] = [...dirs, env[key]].filter(Boolean).join(path.delimiter);
  return env;
}

/** Vulkan is a ~30 MB download that covers every GPU brand; CUDA needs ~600 MB. */
export function pickBuild({ platform, arch, gpu }) {
  const system = { win32: 'win', linux: 'ubuntu', darwin: 'macos' }[platform];
  const kind = platform === 'darwin' ? '' : gpu ? 'vulkan-' : platform === 'win32' ? 'cpu-' : '';
  const key = `${system}-${kind}${arch}.${platform === 'win32' ? 'zip' : 'tar.gz'}`;
  return CHECKSUMS[key] && { name: `llama-${BUILD}-bin-${key}`, sha256: CHECKSUMS[key] };
}

const BLOCKED_BY_POLICY = 0xC0E90002;

export function startProblem(status) {
  if (status === 0) return null;
  if (status === BLOCKED_BY_POLICY) {
    return 'Windows security policy (such as Smart App Control) blocked the downloaded engine, because it is not signed. '
      + 'Install or update Ollama instead: RigTune uses the signed engine inside it.';
  }
  return `The downloaded engine does not start on this PC (code ${status}).`;
}

function renameWithRetry(from, to) {
  for (let tries = 0; ; tries++) {
    try { return fs.renameSync(from, to); } catch (err) {
      if (tries === 20) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250); // a virus scanner may still be reading it
    }
  }
}

/** Unpacks and starts the build in a temporary folder first, so `dir` only ever holds a working engine. */
export function unpackEngine({ data, name, dir, gpu }) {
  const temp = `${dir}.partial`;
  const finished = trackFile(temp);
  try {
    fs.rmSync(temp, { recursive: true, force: true });
    fs.mkdirSync(temp, { recursive: true });
    const archive = path.join(temp, name);
    fs.writeFileSync(archive, data);
    // Windows ships bsdtar, which also opens zip files.
    const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
    const strip = name.endsWith('.zip') ? [] : ['--strip-components=1'];
    const out = spawnSync(tar, ['-xf', archive, '-C', temp, ...strip], { encoding: 'utf8' });
    if (out.status !== 0) throw new Error(`Could not unpack the engine: ${out.stderr}`);
    fs.rmSync(archive);
    const anyEngine = { gpu, usable: () => true };
    const engine = findEngine({ ...anyEngine, searchDirs: [temp] });
    if (!engine) throw new Error('The downloaded build has no llama-server in it.');
    const problem = startProblem(spawnSync(engine.exe, ['--version'], { env: engineEnv(engine), windowsHide: true }).status);
    if (problem) throw new Error(problem);
    fs.rmSync(dir, { recursive: true, force: true });
    renameWithRetry(temp, dir);
    return findEngine({ ...anyEngine, searchDirs: [dir] });
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
    finished();
  }
}

/** Downloads the pinned official llama.cpp build. Nothing is unpacked unless its checksum matches. */
export async function installEngine({ gpu, log = () => {} }) {
  const build = pickBuild({ platform: process.platform, arch: process.arch, gpu });
  if (!build) throw new Error('There is no ready-made engine for this system. Install Ollama, or set RIGTUNE_ENGINE_DIR to a llama.cpp build.');
  log(`Downloading the llama.cpp engine (${build.name}, about 30 MB)...`);
  const res = await fetch(`${DOWNLOADS}/${build.name}`)
    .catch(() => { throw new Error('Could not reach GitHub to download the engine. Check the internet connection, or install Ollama.'); });
  if (!res.ok) throw new Error(`Engine download failed: HTTP ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  if (crypto.createHash('sha256').update(data).digest('hex') !== build.sha256) {
    throw new Error('The downloaded engine failed its checksum. Nothing was installed.');
  }

  return unpackEngine({ data, name: build.name, dir: installedDir(gpu), gpu });
}
