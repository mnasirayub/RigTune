// Settings are tuned once, but free RAM changes with every program the user opens.
import { expertsFit, modelFits, promptCacheFor, ramForExperts, ramForModel } from './tune.js';

const SAFE_VRAM_RESERVE_MIB = 1024;

/** Gives up memory-hungry settings that no longer fit. `reduced` is true when that costs speed. */
export function fitToFreeRam(settings, model, hw) {
  const fitted = { ...settings };
  if (fitted.expertCacheMiB && !expertsFit(model, hw)) {
    delete fitted.expertCacheMiB;
    fitted.vramReserveMiB = SAFE_VRAM_RESERVE_MIB;
  }
  if (fitted.loadMode && !modelFits(model, hw)) delete fitted.loadMode;
  const reduced = fitted.expertCacheMiB !== settings.expertCacheMiB || fitted.loadMode !== settings.loadMode;
  if (fitted.promptCacheMiB !== undefined) fitted.promptCacheMiB = Math.min(fitted.promptCacheMiB, promptCacheFor(hw));
  const neededBytes = Math.max(settings.expertCacheMiB ? ramForExperts(model) : 0, settings.loadMode ? ramForModel(model, hw) : 0);
  return { settings: fitted, reduced, neededBytes };
}

function safest({ context, parallel }, hw) {
  return {
    context,
    ...(parallel ? { parallel } : {}),
    batch: 512,
    promptCacheMiB: 0,
    ...(hw.gpu ? { vramReserveMiB: SAFE_VRAM_RESERVE_MIB } : {}),
  };
}

/** start(settings) -> server. A failed start gets one more try with the safest settings. */
export async function launch({ settings, hw, start, log = console.log }) {
  try {
    return await start(settings);
  } catch (err) {
    log(`The tuned settings did not start: ${err.message}\nTrying again with the safest settings...`);
    return start(safest(settings, hw));
  }
}

/** A PC too slow for the measurements can still run the model. That is remembered, so it is not measured every time. */
export async function tunedOrStart({ start, tuneNow, save, log = console.log }) {
  try {
    return await tuneNow();
  } catch (err) {
    if (!err.tooSlow) throw err;
    log(`${err.message}\nGoing on without measuring. Replies will be slow.`);
    save(start);
    return start;
  }
}
