import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { benchSize, freePort, measure, percentFaster, startServer } from './bench.js';
import { batchSettings, prepareOutput, readPrompts, runBatch } from './batch.js';
import { chat } from './chat.js';
import { fitToFreeRam, launch, tunedOrStart } from './launch.js';
import { findEngine, installEngine } from './engine.js';
import { readModel } from './gguf.js';
import { detectHardware, memoryAdvice, powerAdvice } from './hardware.js';
import { listOllamaModels, resolveModel } from './models.js';
import { measureOllama } from './ollama.js';
import { loadProfile, saveProfile } from './profile.js';
import { recommend } from './recommend.js';
import { checkQuality } from './quality.js';
import { planShrink, shrink } from './shrink.js';
import { streamChat } from './stream.js';
import { buildStages, chatArgs, secondsForTypicalReply, startSettings, toArgs, tune } from './tune.js';

const HELP = `rigtune - runs a local GGUF model as fast as this PC allows

  rigtune list               models already pulled with Ollama
  rigtune recommend          models that suit this PC
  rigtune info <model>       what the model is and how it fits this PC
  rigtune tune <model>       measure settings and save the fastest (a few minutes)
  rigtune run <model>        chat in the terminal
  rigtune serve <model>      OpenAI-compatible API on http://127.0.0.1:8080/v1
  rigtune batch <model> <prompts.txt>   answer many prompts, one per line, in parallel
  rigtune compare <model>    stock Ollama against the tuned settings
  rigtune shrink <model>     make a smaller, faster copy of a mixture-of-experts model
  rigtune check <model>      28 quick questions, to see if a smaller copy got worse

<model> is a .gguf file or an Ollama model name.

  --ctx <n>       context size in tokens (default 4096)
  --port <n>      port for serve (default 8080)
  --no-gpu        use the CPU only
  --no-tune       run or serve without measuring first
  --parallel <n>  batch: prompts answered at the same time (default 2)
  --with <file>   compare: the model RigTune should run against Ollama's
                  check: a second model to ask the same questions
  --out <file>    shrink: where to save the copy
                  batch: where to save the answers (default <prompts>.answers.jsonl)
  --for-ram <gb>  shrink: make it fit a PC with this much RAM and this GPU
`;

const MODEL_COMMANDS = ['info', 'tune', 'run', 'serve', 'compare', 'shrink', 'check', 'batch'];

const gb = (n) => `${(n / 1024 ** 3).toFixed(1)} GB`;
const speeds = (r) => `prompt ${r.promptTps.toFixed(0).padStart(5)} t/s   reply ${r.genTps.toFixed(1).padStart(5)} t/s`;
const show = (s) => Object.entries(s).filter(([k, v]) => k !== 'draftModel' && v !== undefined).map(([k, v]) => `${k}=${v}`).join(' ');

function wholeNumber(value, flag) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${flag} needs a whole number, got "${value}".`);
  return n;
}

function load(ref) {
  const found = resolveModel(ref);
  const { path: file, info, tensors } = readModel(found.path);
  return { ...found, path: file, tensors, info: { ...info, draftPath: found.draftPath } };
}

async function getEngine(hw) {
  const engine = findEngine({ gpu: hw.gpu }) ?? await installEngine({ gpu: hw.gpu, log: console.log });
  const chosen = process.env.RIGTUNE_ENGINE_DIR;
  if (chosen && path.dirname(engine.exe) !== path.normalize(chosen)) {
    console.log(`Note: the engine in RIGTUNE_ENGINE_DIR is missing, too old or does not start. Using ${engine.exe}`);
  }
  return engine;
}

async function tuneModel({ model, hw, engine, context }) {
  console.log(`Tuning ${model.name}. Leave the PC idle for a true result.`);
  const { best, first, trials } = await tune({
    start: startSettings(model.info, hw, context),
    stages: buildStages(model.info, hw),
    finalists: 3,
    runTrial: (s) => measure({ engine, modelPath: model.path, args: toArgs(s), ...benchSize(hw) }),
    onTrial: (t) => console.log(`  ${t.error ? 'did not run'.padEnd(38) : speeds(t.result)}   ${show(t.settings)}`),
  });
  const file = saveProfile({ modelPath: model.path, hw, context, profile: { model: model.name, settings: best.settings, result: best.result, trials } });
  console.log(`\nBest: ${show(best.settings)}`);
  console.log(`A typical reply takes ${best.seconds.toFixed(1)} s, was ${first.seconds.toFixed(1)} s with engine defaults.`);
  console.log(`Saved to ${file}`);
  return best;
}

/** Checks free RAM at this moment, not when RigTune started: tuning may have taken minutes. */
function fitNow(settings, { model, hw }) {
  const fitted = fitToFreeRam(settings, model.info, { ...hw, freeRamBytes: os.freemem() });
  if (fitted.reduced) {
    console.log(`Note: only ${gb(os.freemem())} RAM is free, so ${model.name} runs with lighter, slower settings. Full speed needs about ${gb(fitted.neededBytes)} free: close some programs.`);
  }
  return fitted.settings;
}

async function settingsFor(ctx, noTune) {
  const saved = loadProfile({ modelPath: ctx.model.path, hw: ctx.hw, context: ctx.context });
  if (saved) return saved.settings;
  const start = startSettings(ctx.model.info, ctx.hw, ctx.context);
  if (noTune) return start;
  return tunedOrStart({
    start,
    tuneNow: async () => (await tuneModel(ctx)).settings,
    save: (settings) => saveProfile({ modelPath: ctx.model.path, hw: ctx.hw, context: ctx.context, profile: { model: ctx.model.name, settings, result: null, trials: [] } }),
  });
}

function printPc(hw) {
  console.log(`This PC\n  ${hw.cpu}, ${hw.cores} cores, ${gb(hw.ramBytes)} RAM`);
  console.log(`  ${hw.gpu ? `${hw.gpu.name}${hw.gpu.totalMiB ? `, ${gb(hw.gpu.totalMiB * 1024 ** 2)} VRAM` : ''}` : 'No separate GPU: runs on the CPU'}`);
  if (hw.gpu && !hw.gpu.totalMiB && hw.gpu.vendor !== 'apple') console.log('Note: its memory size is unknown, so advice here counts it as zero.');
}

function printRecommendations(hw) {
  printPc(hw);
  const models = recommend(hw);
  if (!models.length) return console.log('No model in the list fits this PC.');
  console.log('\nModels that fit, best first:');
  for (const m of models) console.log(`  ollama pull ${m.name.padEnd(20)} ${String(m.gb).padStart(4)} GB  ${m.note}`);
}

function printInfo({ model, hw }) {
  const { info } = model;
  console.log(`${model.name}\n  ${info.arch}, ${info.layers} layers, ${gb(info.weightBytes)}, trained for ${info.contextLength} tokens`);
  if (info.isMoe) console.log(`  Mixture of experts: ${gb(info.expertBytes)} of it can sit in RAM at a low speed cost`);
  if (info.hasMtp || info.draftPath) console.log('  Comes with a draft model (tuning checks whether it helps)');
  if (model.ignored) console.log(`Note: RigTune runs the plain model and leaves out what this Ollama model adds: ${model.ignored.join(', ')}.`);
  printPc(hw);
  for (const note of [...powerAdvice(hw), ...memoryAdvice(info, hw)]) console.log(`Note: ${note}`);
}

async function printReply(url, messages) {
  const reply = await streamChat(url, messages, (text) => process.stdout.write(text));
  if (reply.tokensPerSecond) process.stdout.write(`\n[${reply.tokensPerSecond.toFixed(1)} t/s]`);
  return reply.text;
}

async function runServer(ctx, { noTune, port, interactive }) {
  const settings = fitNow(await settingsFor(ctx, noTune), ctx);
  console.log(`Loading ${ctx.model.name}...`);
  const server = await launch({
    settings, hw: ctx.hw, start: (s) => startServer({ engine: ctx.engine, modelPath: ctx.model.path, args: chatArgs(s), port }),
  });
  try {
    if (interactive) {
      console.log('Type a message. /clear starts over, /exit or Ctrl+C leaves.');
      const reply = (messages) => printReply(server.url, messages).catch(async (err) => {
        const stopped = await Promise.race([server.gone, sleep(500, null)]);
        throw stopped === null ? err : Object.assign(new Error(`The engine stopped.\n${stopped}`), { fatal: true });
      });
      await chat({ input: process.stdin, output: process.stdout, reply });
    } else {
      console.log(`Ready: ${server.url}/v1  (Ctrl+C stops it)`);
      throw new Error(`The engine stopped.\n${await server.gone}`); // Ctrl+C ends RigTune itself and never gets here
    }
  } finally {
    await server.stop();
  }
}

async function compare(ctx, other, noTune) {
  const ours = other ? { ...ctx, model: other } : ctx;
  const settings = await settingsFor(ours, noTune);
  console.log('\nMeasuring stock Ollama...');
  const before = await measureOllama({ model: ctx.model.name, context: ctx.context, useGpu: Boolean(ctx.hw.gpu), ...benchSize(ctx.hw) });
  console.log('Measuring tuned settings...');
  const after = await measure({ engine: ctx.engine, modelPath: ours.model.path, args: toArgs(fitNow(settings, ours)), ...benchSize(ctx.hw) });
  console.log(`\n  Ollama    ${speeds(before)}\n  RigTune   ${speeds(after)}`);
  const saved = percentFaster(secondsForTypicalReply(before), secondsForTypicalReply(after));
  console.log(`  Change    prompt ${percentFaster(after.promptTps, before.promptTps)}%, `
    + `reply ${percentFaster(after.genTps, before.genTps)}%, whole answer ${saved}%`);
}

async function check(ctx, other) {
  let reference;
  for (const model of [ctx.model, other].filter(Boolean)) {
    const settings = fitNow(await settingsFor({ ...ctx, model }, true), { ...ctx, model });
    const r = await checkQuality({ engine: ctx.engine, modelPath: model.path, args: toArgs(settings), reference });
    reference ??= r.replies;
    console.log(`\n${model.name}: ${r.correct} of ${r.total} correct`);
    for (const q of r.wrong) console.log(`  wrong: ${q}`);
    if (r.agrees !== null) console.log(`  picks the same next word piece as the first model ${(r.agrees * 100).toFixed(0)}% of the time`);
  }
}

async function makeSmaller({ model, hw, engine }, outOption, forRam) {
  const name = model.name.replace(/[^\w.-]+/g, '-');
  const out = path.resolve(outOption ?? path.join(os.homedir(), '.rigtune', 'models', `${name}-small.gguf`));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const { bavail, bsize } = fs.statfsSync(path.dirname(out));
  const target = forRam && { ramBytes: forRam * 1024 ** 3, vramBytes: (hw.gpu?.totalMiB ?? 0) * 1024 ** 2 };
  const { estimatedBytes, type } = planShrink(model.info, { out, freeBytes: bavail * bsize, target });
  console.log(`\nWriting a ${type} copy of about ${gb(estimatedBytes)}. The original stays as it is.`);
  await shrink({ engine, modelPath: model.path, tensors: model.tensors, out, type, threads: hw.cores });
  console.log(`Saved ${out} (${gb(fs.statSync(out).size)})`);
  console.log(`It gives up some precision, and image input. Check it: rigtune check ${model.name} --with "${out}"`);
}

async function batch(ctx, promptFile, { noTune, outOption, parallel }) {
  const prompts = readPrompts(promptFile);
  const out = path.resolve(outOption ?? `${promptFile}.answers.jsonl`);
  prepareOutput(out);
  const settings = fitNow(await settingsFor(ctx, noTune), ctx);
  console.log(`\nLoading ${ctx.model.name}...`);
  const port = await freePort();
  const server = await launch({
    settings: batchSettings(settings, parallel),
    hw: ctx.hw,
    start: (s) => startServer({ engine: ctx.engine, modelPath: ctx.model.path, args: toArgs(s), port }),
  });
  const ask = async (prompt) => {
    const { text, tokens, finish } = await streamChat(server.url, [{ role: 'user', content: prompt }]);
    return { answer: text, tokens, complete: finish === 'stop' };
  };
  try {
    const started = performance.now();
    const r = await runBatch({
      prompts, out, model: ctx.model.name, parallel, ask,
      onProgress: (p) => console.log(`  ${p.skipped + p.answered + p.failed.length} of ${prompts.length}`),
    });
    const seconds = (performance.now() - started) / 1000;
    if (r.skipped) console.log(`${r.skipped} were already answered.`);
    console.log(`${r.answered} answers in ${seconds.toFixed(0)} s, ${(r.tokens / seconds).toFixed(1)} t/s in total\nSaved to ${out}`);
    for (const f of r.failed) console.error(`Failed: ${f.prompt.slice(0, 60)}: ${f.error}`);
    if (r.failed.length) process.exitCode = 1;
  } finally {
    await server.stop();
  }
}

export async function main(argv) {
  const { values, positionals: [command, ref, promptFile] } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      ctx: { type: 'string', default: '4096' },
      port: { type: 'string', default: '8080' },
      parallel: { type: 'string', default: '2' },
      'for-ram': { type: 'string' },
      with: { type: 'string' },
      out: { type: 'string' },
      'no-tune': { type: 'boolean' },
      'no-gpu': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  if (values.version) return console.log(JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  if (values.help || !command) return console.log(HELP);
  if (command === 'list') {
    const models = listOllamaModels();
    console.log(models.map((m) => `${gb(m.bytes).padStart(9)}  ${m.name}`).join('\n') || 'No Ollama models found. Give a .gguf path instead.');
    return;
  }
  if (command !== 'recommend' && !MODEL_COMMANDS.includes(command)) throw new Error(`Unknown command "${command}". Try rigtune --help.`);
  const hw = { ...detectHardware(), ...(values['no-gpu'] ? { gpu: null } : {}) };
  if (command === 'recommend') return printRecommendations(hw);
  const context = wholeNumber(values.ctx, '--ctx');
  const port = wholeNumber(values.port, '--port');
  const forRam = values['for-ram'] === undefined ? null : wholeNumber(values['for-ram'], '--for-ram');
  const parallel = wholeNumber(values.parallel, '--parallel');
  if (!ref) throw new Error(`rigtune ${command} needs a model: a .gguf file or an Ollama name.`);

  if (command === 'batch' && !promptFile) throw new Error('rigtune batch needs a text file with one prompt per line.');

  const model = load(ref);
  if (command === 'compare' && model.isFile) {
    throw new Error(`compare needs a model Ollama has. For your own file: rigtune compare <ollama model> --with "${ref}"`);
  }
  const other = values.with ? load(values.with) : null;
  printInfo({ model, hw });
  if (command === 'info') return;
  if (model.info.isEmbedding) throw new Error(`${model.name} is an embedding model: it turns text into numbers and cannot chat.`);
  const ctx = { model, hw, context, engine: await getEngine(hw) };
  const noTune = values['no-tune'];
  if (command === 'tune') await tuneModel(ctx);
  else if (command === 'compare') await compare(ctx, other, noTune);
  else if (command === 'batch') await batch(ctx, promptFile, { noTune, outOption: values.out, parallel });
  else if (command === 'check') await check(ctx, other);
  else if (command === 'shrink') await makeSmaller(ctx, values.out, forRam);
  else await runServer(ctx, { noTune, interactive: command === 'run', port: command === 'run' ? await freePort() : port });
}
