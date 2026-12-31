import test from 'node:test';
import assert from 'node:assert/strict';
import { fitToFreeRam, launch, tunedOrStart } from '../src/launch.js';

const GB = 1024 ** 3;
const model = { isMoe: true, layers: 40, weightBytes: 15 * GB, expertBytes: 13 * GB };
const hw = (freeGb) => ({ gpu: { vendor: 'nvidia', totalMiB: 8151 }, ramBytes: 24 * GB, freeRamBytes: freeGb * GB, cores: 10, threads: 16 });
const tuned = { context: 4096, batch: 1024, loadMode: 'none', expertCacheMiB: 5192, threads: 10, promptCacheMiB: 1800 };

test('keeps tuned settings untouched while there is room', () => {
  const { settings, reduced } = fitToFreeRam(tuned, model, hw(18));
  assert.deepEqual({ settings, reduced }, { settings: tuned, reduced: false });
});

test('gives up the expert cache and memory locking when RAM has filled up since tuning', () => {
  const { settings, reduced } = fitToFreeRam(tuned, model, hw(6));
  assert.equal(reduced, true);
  assert.equal(settings.expertCacheMiB, undefined);
  assert.equal(settings.loadMode, undefined);
  assert.equal(settings.vramReserveMiB, 1024);
  assert.equal(settings.threads, 10);
});

test('drops only the expert cache when the model itself still fits', () => {
  const { settings } = fitToFreeRam(tuned, model, hw(13));
  assert.equal(settings.expertCacheMiB, undefined);
  assert.equal(settings.loadMode, 'none');
});

test('shrinks the prompt cache quietly: it costs no speed', () => {
  const plain = { context: 4096, batch: 512, promptCacheMiB: 1800 };
  const { settings, reduced } = fitToFreeRam(plain, model, hw(5));
  assert.deepEqual({ settings, reduced }, { settings: { ...plain, promptCacheMiB: 512 }, reduced: false });
});

test('retries once with the safest settings when the engine cannot start', async () => {
  const tried = [];
  const notes = [];
  const server = await launch({
    settings: { ...tuned, parallel: 2 }, hw: hw(18), log: (m) => notes.push(m),
    start: async (s) => { tried.push(s); if (s.expertCacheMiB) throw new Error('CUDA error: out of memory'); return 'server'; },
  });
  assert.equal(server, 'server');
  assert.deepEqual(tried[1], { context: 4096, parallel: 2, batch: 512, promptCacheMiB: 0, vramReserveMiB: 1024 });
  assert.match(notes.join(), /out of memory/);
});

test('reports the second failure when even the safest settings do not start', async () => {
  let n = 0;
  await assert.rejects(launch({ settings: tuned, hw: hw(18), log: () => {}, start: async () => { throw new Error(`failure ${++n}`); } }), /failure 2/);
});

test('tells how much free RAM brings the full speed back', () => {
  const { neededBytes } = fitToFreeRam(tuned, model, hw(6));
  assert.equal(fitToFreeRam(tuned, model, hw(neededBytes / GB + 0.1)).reduced, false);
  assert.equal(fitToFreeRam(tuned, model, hw(neededBytes / GB - 0.1)).reduced, true);
});

test('a PC too slow to measure still gets to run the model, and is not measured again', async () => {
  const saved = [];
  const tooSlow = Object.assign(new Error('too slow'), { tooSlow: true });
  const settings = await tunedOrStart({ start: tuned, tuneNow: async () => { throw tooSlow; }, save: (s) => saved.push(s), log: () => {} });
  assert.deepEqual(settings, tuned);
  assert.deepEqual(saved, [tuned]);
  await assert.rejects(tunedOrStart({ start: tuned, tuneNow: async () => { throw new Error('broken file'); }, save: () => {}, log: () => {} }), /broken file/);
});
