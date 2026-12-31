// Many prompts at once. Each pass over the model serves several answers, so the slow
// part (moving experts out of RAM or off the disk) is shared between them.
import fs from 'node:fs';
import path from 'node:path';

export function readPrompts(file) {
  const prompts = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!prompts.length) throw new Error(`${file} has no prompts. Write one per line.`);
  return prompts;
}

export function batchSettings(settings, parallel) {
  const { draft, draftModel, ...rest } = settings;
  return {
    ...rest,
    context: settings.context * parallel, // the engine divides this between the prompts
    parallel,
    // The larger context needs VRAM that the cache would otherwise take.
    ...(settings.expertCacheMiB ? { expertCacheMiB: Math.floor(settings.expertCacheMiB * 0.85) } : {}),
  };
}

/** Called before the model loads: hours of answers must not be lost to a wrong path. */
export function prepareOutput(out) {
  try {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.appendFileSync(out, '');
    if (!fs.statSync(out).isFile()) throw new Error('it is not a file');
  } catch (err) {
    throw new Error(`${out} cannot be written: ${err.message}`);
  }
}

const key = (index, model, prompt) => `${index}\n${model}\n${prompt}`;

function finishedKeys(out) {
  if (!fs.existsSync(out)) return new Set();
  const text = fs.readFileSync(out, 'utf8');
  if (text && !text.endsWith('\n')) fs.appendFileSync(out, '\n'); // a stopped run can leave half a line
  const done = new Set();
  for (const line of text.split('\n')) {
    try {
      const { index, model, prompt } = JSON.parse(line);
      done.add(key(index, model, prompt));
    } catch { /* half-written line: that prompt is asked again */ }
  }
  return done;
}

/** ask(prompt) -> { answer, tokens }. Every answer is saved at once, so a stopped run can continue. */
export async function runBatch({ prompts, out, model, parallel, ask, onProgress = () => {} }) {
  const done = finishedKeys(out);
  const todo = prompts.map((prompt, index) => ({ prompt, index })).filter((p) => !done.has(key(p.index, model, p.prompt)));
  const result = { skipped: prompts.length - todo.length, answered: 0, tokens: 0, failed: [] };
  const worker = async () => {
    while (todo.length) {
      const { prompt, index } = todo.shift();
      let reply;
      try { reply = await ask(prompt); } catch (err) { result.failed.push({ prompt, error: err.message }); }
      if (reply) {
        try {
          fs.appendFileSync(out, `${JSON.stringify({ index, model, prompt, ...reply })}\n`);
        } catch (err) {
          todo.length = 0; // no point in writing answers nobody will see
          throw err;
        }
        result.answered += 1;
        result.tokens += reply.tokens;
      }
      onProgress(result);
    }
  };
  await Promise.all(Array.from({ length: parallel }, worker));
  return result;
}
