import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStages, chatArgs, startSettings, toArgs, secondsForTypicalReply, tune } from '../src/tune.js';

const GB = 1024 ** 3;
const moe = { isMoe: true, hasMtp: true, layers: 40, weightBytes: 22 * GB, expertBytes: 19 * GB };
const dense = { isMoe: false, hasMtp: false, layers: 32, weightBytes: 4 * GB, expertBytes: 0 };
const laptop = { gpu: { name: 'RTX', totalMiB: 8151 }, ramBytes: 24 * GB, cores: 10, threads: 16 };
const noGpu = { gpu: null, ramBytes: 8 * GB, cores: 4, threads: 8 };

const optionsOf = (stages) => stages.flatMap((s) => s.options);

test('tries the built-in draft layer only when the model has one', () => {
  assert.ok(optionsOf(buildStages(moe, laptop)).some((o) => o.draft > 0));
  assert.ok(!optionsOf(buildStages(dense, laptop)).some((o) => o.draft > 0));
});

test('does not try VRAM settings on a machine without a GPU', () => {
  assert.ok(!optionsOf(buildStages(dense, noGpu)).some((o) => 'vramReserveMiB' in o));
});

test('never asks for more threads than the CPU has', () => {
  for (const o of optionsOf(buildStages(dense, noGpu))) assert.ok((o.threads ?? 0) <= 8);
});

test('turns settings into engine arguments', () => {
  assert.deepEqual(
    toArgs({ context: 4096, batch: 2048, draft: 2, vramReserveMiB: 512, threads: 6 }),
    ['-c', '4096', '-b', '2048', '-ub', '2048', '--fit-target', '512', '-t', '6',
      '--spec-type', 'draft-mtp', '--spec-draft-n-max', '2']);
});

test('scores a trial by the time a typical reply takes', () => {
  // 600 prompt tokens at 200/s = 3 s, 300 reply tokens at 30/s = 10 s
  assert.equal(secondsForTypicalReply({ promptTps: 200, genTps: 30 }), 13);
});

test('keeps an improvement, drops a regression, and carries the winner forward', async () => {
  const seen = [];
  const speed = (s) => ({ promptTps: s.batch === 2048 ? 400 : 200, genTps: s.threads === 4 ? 10 : 30 });
  const result = await tune({
    start: { batch: 512 },
    stages: [{ name: 'batch', options: [{ batch: 2048 }] }, { name: 'threads', options: [{ threads: 4 }] }],
    runTrial: async (s) => { seen.push(s); return speed(s); },
  });
  assert.deepEqual(result.best.settings, { batch: 2048 });
  assert.deepEqual(seen.at(-1), { batch: 2048, threads: 4 });
});

test('a setting that crashes the engine is skipped, not fatal', async () => {
  const result = await tune({
    start: { batch: 512 },
    stages: [{ name: 'batch', options: [{ batch: 4096 }] }],
    runTrial: async (s) => { if (s.batch === 4096) throw new Error('out of memory'); return { promptTps: 1, genTps: 1 }; },
  });
  assert.deepEqual(result.best.settings, { batch: 512 });
  assert.match(result.trials.at(-1).error, /out of memory/);
});

test('ignores a gain that is within measurement noise', async () => {
  const result = await tune({
    start: { batch: 512 },
    stages: [{ name: 'batch', options: [{ batch: 1024 }] }],
    runTrial: async (s) => ({ promptTps: 100, genTps: s.batch === 1024 ? 30.2 : 30 }),
  });
  assert.deepEqual(result.best.settings, { batch: 512 });
});

test('fails clearly when even the starting settings do not run', async () => {
  await assert.rejects(
    tune({ start: {}, stages: [], runTrial: async () => { throw new Error('bad model'); } }),
    /bad model/);
});

test('loads fully into memory only when the model fits, so small PCs can still page from disk', () => {
  assert.equal(startSettings(moe, laptop, 4096).loadMode, 'none');
  assert.equal(startSettings(moe, noGpu, 4096).loadMode, undefined);
  assert.deepEqual(toArgs({ loadMode: 'none' }), ['--load-mode', 'none']);
});

test('chat reuses repeated text, but benchmarks never do because it would inflate them', () => {
  assert.deepEqual(chatArgs({ batch: 512 }).slice(-2), ['--spec-type', 'ngram-mod']);
  assert.ok(!toArgs({ batch: 512 }).includes('ngram-mod'));
  assert.equal(chatArgs({ draft: 1 }).filter((a) => a === '--spec-type').length, 1);
});

test('re-measures the finalists, so one unlucky trial cannot hide the fastest settings', async () => {
  const calls = {};
  const runTrial = async (s) => {
    const n = calls[s.batch] = (calls[s.batch] ?? 0) + 1;
    if (s.batch === 1024) return { promptTps: 500, genTps: n === 1 ? 28 : 36 };
    return { promptTps: s.batch === 2048 ? 440 : 250, genTps: 34 };
  };
  const result = await tune({
    start: { batch: 512 }, stages: [{ name: 'batch', options: [{ batch: 1024 }, { batch: 2048 }] }], runTrial, finalists: 3,
  });
  assert.equal(result.best.settings.batch, 1024);
});

test('uses a separate draft model when the download came with one', () => {
  const stages = buildStages({ ...dense, draftPath: 'd.gguf' }, laptop);
  const options = optionsOf(stages).filter((o) => o.draft);
  assert.ok(options.length > 1);
  assert.ok(options.every((o) => o.draftModel === 'd.gguf'));
  const args = toArgs(options[0]);
  assert.equal(args[args.indexOf('--spec-draft-model') + 1], 'd.gguf');
});

test('skips CPU thread trials when the whole model fits in VRAM', () => {
  const names = (m) => buildStages(m, laptop).map((s) => s.name);
  assert.ok(!names(dense).includes('CPU threads'));
  assert.ok(names(moe).includes('CPU threads'));
});

const small = { ...moe, weightBytes: 15 * GB, expertBytes: 13 * GB };
const nvidia = (freeGb) => ({ ...laptop, gpu: { vendor: 'nvidia', name: 'RTX', totalMiB: 8151 }, freeRamBytes: freeGb * GB });

test('tries the expert cache only when the experts fit in free RAM, since it locks them there', () => {
  const sizes = (hw) => optionsOf(buildStages(small, hw)).map((o) => o.expertCacheMiB).filter(Boolean);
  assert.ok(sizes(nvidia(18)).length > 0);
  assert.ok(sizes(nvidia(18)).every((n) => n > 1000 && n < 6000));
  assert.deepEqual(sizes(nvidia(6)), []);
});

test('the expert cache keeps experts on the CPU side and replaces the VRAM reserve', () => {
  const option = optionsOf(buildStages(small, nvidia(18))).find((o) => o.expertCacheMiB);
  const args = toArgs({ vramReserveMiB: 256, ...option });
  assert.ok(args.includes('-cmoe') && args.includes('--moe-cache-mib'));
  assert.ok(!args.includes('--fit-target'));
});

test('locks the model in memory by free RAM, not installed RAM', () => {
  assert.equal(startSettings(small, nvidia(18), 4096).loadMode, 'none');
  assert.equal(startSettings(small, nvidia(6), 4096).loadMode, undefined);
});

test('leaves on-demand tables on disk, which needs memory mapping', () => {
  assert.equal(startSettings({ ...small, lazyBytes: 12 * GB }, nvidia(18), 4096).loadMode, undefined);
});

test('falls back to loading from disk when the first settings run out of memory', async () => {
  const result = await tune({
    start: { batch: 512, loadMode: 'none' }, stages: [],
    runTrial: async (s) => { if (s.loadMode) throw new Error('out of memory'); return { promptTps: 1, genTps: 1 }; },
  });
  assert.deepEqual(result.best.settings, { batch: 512 });
});

test('tries the expert cache together with a big batch, because it only wins as a pair', () => {
  const options = optionsOf(buildStages(small, nvidia(18))).filter((o) => o.expertCacheMiB);
  assert.ok(options.every((o) => o.batch >= 1024));
});

test('stops a stage early when more of the same setting only gets slower', async () => {
  const tried = [];
  await tune({
    start: { batch: 512 },
    stages: [{ name: 'draft', stopWhenWorse: true, options: [{ draft: 1 }, { draft: 3 }, { draft: 5 }] }],
    runTrial: async (s) => { tried.push(s.draft); return { promptTps: 100, genTps: s.draft ? 20 : 30 }; },
  });
  assert.deepEqual(tried, [undefined, 1]);
});

test('does not lock a model that would leave the PC without spare memory', () => {
  const twoBit = { ...moe, weightBytes: 11.65 * GB, expertBytes: 10.1 * GB };
  assert.equal(startSettings(twoBit, nvidia(5.2), 4096).loadMode, undefined);
  assert.equal(startSettings(twoBit, nvidia(14), 4096).loadMode, 'none');
});

test('passes the number of parallel prompts to the engine', () => {
  assert.deepEqual(toArgs({ parallel: 4 }), ['-np', '4']);
});

test('without a GPU the model is mapped from disk: same speed, a third of the memory', () => {
  assert.equal(startSettings(dense, { ...noGpu, freeRamBytes: 60 * GB }, 4096).loadMode, undefined);
});

test('caps the saved-prompt cache by free RAM, because the engine would let it grow to 8 GB', () => {
  assert.equal(startSettings(dense, { ...noGpu, freeRamBytes: 3 * GB }, 4096).promptCacheMiB, 307);
  assert.equal(startSettings(dense, { ...noGpu, freeRamBytes: 200 * GB }, 4096).promptCacheMiB, 8192);
  const args = toArgs({ promptCacheMiB: 307 });
  assert.deepEqual(args, ['--cache-ram', '307']);
});

test('tuning without a GPU skips batch sizes, which only matter for moving data to one', () => {
  assert.deepEqual(buildStages(dense, noGpu).map((s) => s.name), ['CPU threads']);
});

test('passes on that the PC was too slow, so the caller can go on without measuring', async () => {
  const runTrial = async () => { throw Object.assign(new Error('slow'), { tooSlow: true }); };
  await assert.rejects(tune({ start: { batch: 512 }, stages: [], runTrial }), (e) => e.tooSlow === true);
});
