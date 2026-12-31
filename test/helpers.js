// Builds small but real GGUF files so the parser is tested on actual bytes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const str = (s) => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)]);

function value(v) {
  if (typeof v === 'string') return [u32(8), str(v)];
  if (Array.isArray(v)) return [u32(9), u32(8), u64(v.length), ...v.map(str)];
  return [u32(4), u32(v)];
}

export function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'rigtune-test-'));
}

export function writeGguf(file, { meta = {}, tensors = [] }) {
  const parts = [Buffer.from('GGUF'), u32(3), u64(tensors.length), u64(Object.keys(meta).length)];
  for (const [k, v] of Object.entries(meta)) parts.push(str(k), ...value(v));
  for (const [name, dims, type] of tensors) {
    parts.push(str(name), u32(dims.length), ...dims.map(u64), u32(type), u64(0));
  }
  fs.writeFileSync(file, Buffer.concat(parts));
  return file;
}

export const fakeEngine = {
  exe: process.execPath,
  backendFile: null,
  prefixArgs: [fileURLToPath(new URL('./fake-engine.js', import.meta.url))],
};
