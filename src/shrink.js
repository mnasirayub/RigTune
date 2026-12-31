import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { engineEnv } from './engine.js';
import { isExpert } from './gguf.js';
import { track, trackFile } from './processes.js';

const GB = 1024 ** 3;
const TYPES = [{ type: 'q3_K', bits: 110 * 8 / 256 }, { type: 'q2_K', bits: 84 * 8 / 256 }];
const SYSTEM_BYTES = 5.7 * GB; // Windows with a few apps open, measured
const USABLE_VRAM = 0.85;

/**
 * Only expert weights shrink: they are most of the file, and each token uses only a few.
 * With a target PC, picks the most precise type that fits it; without one, 3-bit.
 */
export function planShrink(model, { out, freeBytes, target }) {
  if (!model.isMoe) {
    throw new Error('shrink works on mixture-of-experts models only. For this one, download a smaller quant instead.');
  }
  const sizeAt = ({ bits }) => model.weightBytes - model.expertBytes * (1 - bits / model.expertBits);
  const room = target && target.ramBytes - SYSTEM_BYTES + target.vramBytes * USABLE_VRAM;
  const choice = target ? TYPES.find((t) => sizeAt(t) - (model.lazyBytes ?? 0) <= room) : TYPES[0];
  if (!choice) {
    throw new Error(`Even at 2-bit this model needs ${Math.ceil(sizeAt(TYPES.at(-1)) / GB)} GB, and that PC has about `
      + `${Math.floor(room / GB)} GB to spare. It does not fit.`);
  }
  if (model.expertBits <= choice.bits * 1.05) throw new Error('This model is already as small as shrink would make it.');
  if (fs.existsSync(out)) throw new Error(`${out} already exists. Choose another name with --out.`);
  const estimatedBytes = sizeAt(choice);
  if (freeBytes < estimatedBytes * 1.05) {
    throw new Error(`Needs about ${Math.ceil(estimatedBytes / 1024 ** 3)} GB free. Choose another drive with --out.`);
  }
  return { estimatedBytes, type: choice.type };
}

// ggml tensor type numbers, by the names llama-quantize takes
const TYPE_NAMES = {
  0: 'f32', 1: 'f16', 2: 'q4_0', 3: 'q4_1', 6: 'q5_0', 7: 'q5_1', 8: 'q8_0', 10: 'q2_K', 11: 'q3_K', 12: 'q4_K', 13: 'q5_K',
  14: 'q6_K', 16: 'iq2_xxs', 17: 'iq2_xs', 18: 'iq3_xxs', 19: 'iq1_s', 20: 'iq4_nl', 21: 'iq3_s', 22: 'iq2_s', 23: 'iq4_xs',
  29: 'iq1_m', 30: 'bf16', 34: 'tq1_0', 35: 'tq2_0',
};
const ALREADY_SMALL = { q3_K: [10, 11, 16, 17, 18, 19, 21, 22, 29, 34, 35], q2_K: [10, 16, 17, 19, 22, 29, 34, 35] };

/** The engine renames Ollama's draft layer to the block after the last one, before the rules are applied. */
function namesInEngine(name, blocks) {
  const renamed = name
    .replace(/^mtp\.layers\.(\d+)\./, (_, n) => `blk.${blocks + Number(n)}.`)
    .replace(/^mtp\.fc\./, `blk.${blocks}.nextn.eh_proj.`);
  return [...new Set([name, renamed])];
}

/** One rule per tensor. Without a rule llama-quantize also turns everything else into 4-bit. */
export function tensorTypes(tensors, expertType) {
  const blocks = 1 + tensors.reduce((max, t) => Math.max(max, Number(t.name.match(/^blk\.(\d+)\./)?.[1] ?? -1)), -1);
  return tensors.filter((t) => t.dims.length > 1).flatMap(({ name, type }) => {
    const current = TYPE_NAMES[type];
    if (!current) throw new Error(`shrink does not know the weight format of ${name} (type ${type}).`);
    const wanted = isExpert(name) && !ALREADY_SMALL[expertType].includes(type) ? expertType : current;
    return namesInEngine(name, blocks).map((n) => `^${n.replace(/[^\w-]/g, '\\$&')}$=${wanted}`);
  });
}

export async function shrink({ engine, modelPath, tensors, out, type, threads }) {
  const exe = path.join(path.dirname(engine.exe), path.basename(engine.exe).replace('server', 'quantize'));
  if (!fs.existsSync(exe)) throw new Error('This engine build has no llama-quantize tool.');
  // Written under a temporary name, so an interrupted run never looks like a finished model.
  const partial = `${out}.partial`;
  const rules = `${out}.types`;
  const written = [trackFile(partial), trackFile(rules)];
  fs.writeFileSync(rules, `${tensorTypes(tensors, type).join('\n')}\n`);
  const child = track(spawn(exe, ['--allow-requantize', '--tensor-type-file', rules,
    modelPath, partial, 'Q4_K_M', String(threads)], { env: engineEnv(engine), windowsHide: true }));
  let log = '';
  const keep = (d) => { log = (log + d).slice(-4000); };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  const code = await new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });
  fs.rmSync(rules, { force: true });
  if (code !== 0) {
    fs.rmSync(partial, { force: true });
    throw new Error(`Shrinking failed:\n${log.slice(-500)}`);
  }
  fs.renameSync(partial, out);
  written.forEach((done) => done());
}
