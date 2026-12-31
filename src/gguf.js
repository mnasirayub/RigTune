import fs from 'node:fs';
import path from 'node:path';

const GB = 1024 ** 3;
const SCALAR_SIZE = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

// ggml tensor type -> [values per block, bytes per block]
const BLOCK = {
  0: [1, 4], 1: [1, 2], 2: [32, 18], 3: [32, 20], 6: [32, 22], 7: [32, 24], 8: [32, 34],
  10: [256, 84], 11: [256, 110], 12: [256, 144], 13: [256, 176], 14: [256, 210], 15: [256, 292],
  16: [256, 66], 17: [256, 74], 18: [256, 98], 19: [256, 50], 20: [32, 18], 21: [256, 110],
  22: [256, 82], 23: [256, 136], 24: [1, 1], 25: [1, 2], 26: [1, 4], 27: [1, 8], 28: [1, 8],
  29: [256, 56], 30: [1, 2], 34: [256, 54], 35: [256, 66], 39: [32, 17],
};

/** Sequential reader that keeps only one chunk in memory, so huge files stay cheap. */
class Reader {
  constructor(fd, chunkSize) {
    this.fd = fd;
    this.chunkSize = chunkSize;
    this.buf = Buffer.alloc(0);
    this.pos = 0;
    this.filePos = 0;
  }

  take(n) {
    if (this.pos + n > this.buf.length) {
      const rest = this.buf.subarray(this.pos);
      const next = Buffer.alloc(Math.max(this.chunkSize, n));
      const got = fs.readSync(this.fd, next, 0, next.length, this.filePos);
      this.filePos += got;
      this.buf = Buffer.concat([rest, next.subarray(0, got)]);
      this.pos = 0;
      if (this.buf.length < n) throw new Error('GGUF file is truncated: the download looks incomplete.');
    }
    const out = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  u32() { return this.take(4).readUInt32LE(0); }
  u64() { return Number(this.take(8).readBigUInt64LE(0)); }

  length() {
    const n = this.u64();
    if (n > GB) throw new Error('GGUF header is damaged: impossible length.');
    return n;
  }

  string() { return this.take(this.length()).toString('utf8'); }

  value(type) {
    if (type === 8) return this.string();
    if (type === 9) {
      const itemType = this.u32();
      const n = this.length();
      const items = [];
      for (let i = 0; i < n; i++) items.push(this.value(itemType));
      return items;
    }
    const size = SCALAR_SIZE[type];
    if (!size) throw new Error(`GGUF header is damaged: unknown value type ${type}.`);
    const b = this.take(size);
    switch (type) {
      case 0: return b.readUInt8(0);
      case 1: return b.readInt8(0);
      case 2: return b.readUInt16LE(0);
      case 3: return b.readInt16LE(0);
      case 4: return b.readUInt32LE(0);
      case 5: return b.readInt32LE(0);
      case 6: return b.readFloatLE(0);
      case 7: return b.readUInt8(0) !== 0;
      case 10: return Number(b.readBigUInt64LE(0));
      case 11: return Number(b.readBigInt64LE(0));
      default: return b.readDoubleLE(0);
    }
  }
}

function tensorBytes(dims, type) {
  const [per, bytes] = BLOCK[type] ?? [1, 1];
  return (dims.reduce((a, b) => a * b, 1) / per) * bytes;
}

/** Reads only the header: metadata and tensor list. Never loads weights. */
export function readGguf(file, { chunkSize = 4 << 20 } = {}) {
  const fd = fs.openSync(file, 'r');
  try {
    const magic = Buffer.alloc(4);
    fs.readSync(fd, magic, 0, 4, 0);
    if (magic.toString('latin1') !== 'GGUF') throw new Error(`${file} is not a GGUF file.`);
    const r = new Reader(fd, chunkSize);
    r.take(4);
    const version = r.u32();
    const tensorCount = r.u64();
    const metaCount = r.u64();
    const meta = {};
    for (let i = 0; i < metaCount; i++) {
      const key = r.string();
      meta[key] = r.value(r.u32());
    }
    const tensors = [];
    for (let i = 0; i < tensorCount; i++) {
      const name = r.string();
      const dims = Array.from({ length: r.u32() }, () => r.u64());
      const type = r.u32();
      const offset = r.u64();
      tensors.push({ name, dims, type, offset, bytes: tensorBytes(dims, type) });
    }
    return { file, version, meta, tensors, fileBytes: fs.fstatSync(fd).size };
  } finally {
    fs.closeSync(fd);
  }
}

const LAZY_MIN_BYTES = 4 * GB; // the engine's own threshold for reading a table on demand
export const isExpert = (name) => /^(blk|mtp\.layers)\.\d+\..*_exps\./.test(name);

/** The facts tuning needs, in one flat object. */
export function describeModel(gguf) {
  const { meta, tensors } = gguf;
  const arch = meta['general.architecture'] ?? 'unknown';
  const printable = (s) => String(s).replace(/[\u0000-\u001f\u007f-\u009f]/g, ''); // file text must not drive the terminal
  const sum = (list) => list.reduce((a, t) => a + t.bytes, 0);
  const experts = tensors.filter((t) => isExpert(t.name));
  const expertBytes = sum(experts);
  const expertValues = experts.reduce((a, t) => a + t.dims.reduce((x, y) => x * y, 1), 0);
  return {
    arch: printable(arch),
    isEmbedding: meta[`${arch}.pooling_type`] !== undefined,
    layers: meta[`${arch}.block_count`] ?? 0,
    contextLength: meta[`${arch}.context_length`] ?? 0,
    fileBytes: gguf.fileBytes,
    weightBytes: sum(tensors),
    expertBytes,
    lazyBytes: sum(tensors.filter((t) => /per_layer|ngram/.test(t.name) && t.bytes > LAZY_MIN_BYTES)),
    expertBits: expertValues ? expertBytes * 8 / expertValues : 0,
    isMoe: expertBytes > 0,
    hasMtp: tensors.some((t) => /^mtp\.|\.nextn\./.test(t.name)),
  };
}

/** Describes a model, including one split into name-00001-of-00003.gguf parts. The engine wants the first part. */
export function readModel(file) {
  const split = path.basename(file).match(/^(.*)-(\d{5})-of-(\d{5})\.gguf$/i);
  if (!split) {
    const gguf = readGguf(file);
    return { path: file, info: describeModel(gguf), tensors: gguf.tensors };
  }
  const parts = Array.from({ length: Number(split[3]) }, (_, i) =>
    path.join(path.dirname(file), `${split[1]}-${String(i + 1).padStart(5, '0')}-of-${split[3]}.gguf`));
  const missing = parts.filter((p) => !fs.existsSync(p)).map((p) => path.basename(p));
  if (missing.length) throw new Error(`This model comes in ${parts.length} files. ${missing.join(', ')} is missing from ${path.dirname(file)}.`);
  const all = parts.map((p) => readGguf(p));
  const tensors = all.flatMap((g) => g.tensors);
  return {
    path: parts[0],
    tensors,
    info: describeModel({
      ...all[0],
      tensors,
      fileBytes: all.reduce((a, g) => a + g.fileBytes, 0),
    }),
  };
}
