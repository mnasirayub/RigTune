import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Raise this when the tuner learns new settings, so older results are not reused.
const TUNER_VERSION = 3;
const defaultDir = () => path.join(os.homedir(), '.rigtune', 'profiles');

/** Settings are only valid for this model file, on this machine, at this context size. */
function profileFile(dir, modelPath, hw, context, version) {
  const { size, mtimeMs } = fs.statSync(modelPath);
  const id = JSON.stringify([version, modelPath, size, mtimeMs, hw.cpu, hw.ramBytes, hw.gpu?.name ?? null, context]);
  return path.join(dir, `${crypto.createHash('sha256').update(id).digest('hex').slice(0, 16)}.json`);
}

export function saveProfile({ dir = defaultDir(), modelPath, hw, context, profile, version = TUNER_VERSION }) {
  fs.mkdirSync(dir, { recursive: true });
  const file = profileFile(dir, modelPath, hw, context, version);
  fs.writeFileSync(file, JSON.stringify(profile, null, 2));
  return file;
}

export function loadProfile({ dir = defaultDir(), modelPath, hw, context, version = TUNER_VERSION }) {
  try {
    const profile = JSON.parse(fs.readFileSync(profileFile(dir, modelPath, hw, context, version), 'utf8'));
    return profile?.settings ? profile : null;
  } catch { return null; } // none yet, or damaged: tune again
}
