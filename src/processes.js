// Engines hold many gigabytes, so none may outlive RigTune: not on Ctrl+C, not when the window closes.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

const running = new Set();
const unfinishedFiles = new Set();
let installed = false;

function install() {
  if (installed) return;
  installed = true;
  process.on('exit', () => {
    for (const child of running) killTree(child);
    for (const file of unfinishedFiles) {
      try { fs.rmSync(file, { recursive: true, force: true }); } catch { /* still open in the program that was just killed */ }
    }
  });
  // Without a handler a signal ends Node before 'exit' runs.
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) process.on(signal, () => process.exit(code));
}

/** Ollama starts an engine of its own, and Windows does not end grandchildren by itself. */
function killTree(child) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
  else child.kill();
}

/** Makes sure this child ends no later than RigTune does. */
export function track(child) {
  install();
  if (!child.pid) return child; // it never started
  running.add(child);
  child.once('exit', () => running.delete(child));
  return child;
}

/** Removes the file or folder if RigTune is interrupted. Call the returned function once it is complete. */
export function trackFile(file) {
  install();
  unfinishedFiles.add(file);
  return () => unfinishedFiles.delete(file);
}
