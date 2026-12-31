// Finds good settings by measuring, one group at a time. Each group starts from
// the best settings so far, so a full search stays at about ten short trials.

const TYPICAL_PROMPT_TOKENS = 600;
const TYPICAL_REPLY_TOKENS = 300;
const MIN_GAIN = 0.02; // smaller differences are measurement noise

export function secondsForTypicalReply({ promptTps, genTps }) {
  return TYPICAL_PROMPT_TOKENS / promptTps + TYPICAL_REPLY_TOKENS / genTps;
}

const MIB = 1024 ** 2;
const SPARE_BYTES = 2 * 1024 ** 3;
const freeRam = (hw) => hw.freeRamBytes ?? hw.ramBytes * 0.8;

/** The expert cache locks every expert in RAM. A PC without room for that grinds to a halt. */
export const ramForExperts = (model) => model.expertBytes + SPARE_BYTES;
export const expertsFit = (model, hw) => ramForExperts(model) < freeRam(hw);

export const ramForModel = (model, hw) => model.weightBytes + SPARE_BYTES - (hw.gpu?.totalMiB ?? 0) * MIB * 0.85;

/**
 * Whether to copy the model into memory instead of mapping it from disk.
 * Locking the last gigabytes makes Windows swap, and mapping is just as quick there.
 * Without a GPU mapping is as fast and leaves two thirds of the memory reclaimable.
 * On-demand tables only stay on disk when the file is mapped.
 */
export function modelFits(model, hw) {
  if (!hw.gpu || model.lazyBytes) return false;
  return ramForModel(model, hw) < freeRam(hw);
}

export const promptCacheFor = (hw) => Math.min(8192, Math.floor(freeRam(hw) / MIB / 10));

/** Often-used experts live in VRAM, the rest in RAM. */
function expertCacheStage(model, hw) {
  if (!model.isMoe || hw.gpu?.vendor !== 'nvidia' || !expertsFit(model, hw)) return [];
  const otherWeightsMiB = (model.weightBytes - (model.lazyBytes ?? 0) - model.expertBytes) / MIB;
  const room = Math.floor(hw.gpu.totalMiB * 0.87 - otherWeightsMiB - 300);
  if (room < 1024) return [];
  // The cache slows prompts down and a big batch wins that back, so they are tried as a pair.
  const options = [[room, 1024], [room, 2048], [Math.floor(room * 0.85), 2048]]
    .map(([expertCacheMiB, batch]) => ({ expertCacheMiB, batch, vramReserveMiB: undefined }));
  return [{ name: 'expert cache', options }];
}

export function buildStages(model, hw) {
  const stages = [];
  if (hw.gpu) {
    stages.push({ name: 'VRAM use', options: [{ vramReserveMiB: 512 }, { vramReserveMiB: 256 }] });
  }
  if (hw.gpu) stages.push({ name: 'batch size', options: [{ batch: 1024 }, { batch: 2048 }] });
  stages.push(...expertCacheStage(model, hw));
  const allInVram = model.weightBytes < (hw.gpu?.totalMiB ?? 0) * 1024 ** 2 * 0.8;
  if (!allInVram) {
    const choices = [Math.max(1, Math.floor(hw.cores / 2)), hw.cores, hw.threads];
    stages.push({ name: 'CPU threads', options: [...new Set(choices)].map((threads) => ({ threads })) });
  }
  if (model.draftPath || model.hasMtp) {
    const extra = model.draftPath ? { draftModel: model.draftPath } : {};
    stages.push({ name: 'draft', stopWhenWorse: true, options: [1, 3, 5].map((draft) => ({ draft, ...extra })) });
  }
  return stages;
}

export function startSettings(model, hw, context) {
  return {
    context,
    batch: 512,
    promptCacheMiB: promptCacheFor(hw),
    ...(modelFits(model, hw) ? { loadMode: 'none' } : {}),
    ...(hw.gpu ? { vramReserveMiB: 1024 } : {}),
  };
}

export function toArgs(s) {
  const args = [];
  const add = (flag, v) => { if (v !== undefined) args.push(flag, String(v)); };
  add('-c', s.context);
  add('-np', s.parallel);
  add('--load-mode', s.loadMode);
  add('-b', s.batch);
  add('-ub', s.batch);
  add('--cache-ram', s.promptCacheMiB);
  add('--fit-target', s.vramReserveMiB);
  if (s.expertCacheMiB) args.push('-cmoe', '--moe-cache-mib', String(s.expertCacheMiB));
  add('-t', s.threads);
  if (s.draft) args.push('--spec-type', 'draft-mtp', '--spec-draft-n-max', String(s.draft));
  add('--spec-draft-model', s.draftModel);
  return args;
}

/** For real use: guesses text that already appeared, which speeds up edits and repeated passages. */
export function chatArgs(s) {
  return s.draft ? toArgs(s) : [...toArgs(s), '--spec-type', 'ngram-mod'];
}

/**
 * runTrial(settings) -> { promptTps, genTps }. It may throw: settings that crash
 * the engine (usually out of memory) are recorded and skipped.
 */
export async function tune({ start, stages, runTrial, finalists = 0, onTrial = () => {} }) {
  const trials = [];
  let lastError;
  const attempt = async (stage, settings) => {
    const trial = { stage, settings };
    try {
      trial.result = await runTrial(settings);
      trial.seconds = secondsForTypicalReply(trial.result);
    } catch (err) {
      trial.error = err.message;
      lastError = err;
    }
    trials.push(trial);
    onTrial(trial);
    return trial;
  };

  let best = await attempt('start', start);
  if (best.error && start.loadMode) {
    const { loadMode, ...fromDisk } = start;
    best = await attempt('start', fromDisk);
  }
  if (best.error) throw lastError;
  for (const stage of stages) {
    const base = best;
    for (const option of stage.options) {
      const trial = await attempt(stage.name, { ...base.settings, ...option });
      if (!trial.error && trial.seconds < best.seconds * (1 - MIN_GAIN)) best = trial;
      else if (stage.stopWhenWorse && (trial.error || trial.seconds > base.seconds)) break;
    }
  }

  // One slow moment can sink a good trial, so the closest contenders get a second
  // measurement. Interference only ever slows a run, so the better of the two counts.
  const contenders = trials.filter((t) => !t.error).sort((a, b) => a.seconds - b.seconds).slice(0, finalists);
  if (contenders.length > 1) {
    let fastest = Infinity;
    for (const contender of contenders) {
      const again = await attempt('final', contender.settings);
      const better = !again.error && again.seconds < contender.seconds ? again : contender;
      if (better.seconds < fastest) {
        fastest = better.seconds;
        best = better;
      }
    }
  }
  return { best, first: trials.find((t) => !t.error), trials };
}
