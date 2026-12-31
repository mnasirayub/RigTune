import { spawn } from 'node:child_process';
import net from 'node:net';
import { engineEnv } from './engine.js';
import { track } from './processes.js';

const FILLER = 'The history of computing spans mechanical calculators, vacuum tubes, transistors and '
  + 'integrated circuits. Each step made machines smaller, cheaper and faster, and changed who could use them. ';
const TASKS = [
  'Summarise the text in detail, then explain how a CPU cache works.',
  'Ignore the text. Write a Python function that merges overlapping intervals, with comments and an example.',
  'Ignore the text. Write a short story about a fisherman in Karachi who finds an old map.',
  'Ignore the text. Explain in Urdu why the seasons change, for a ten-year-old.',
];
const START_TIMEOUT_MS = 600_000; // a big model on a hard disk needs minutes
const REPLY_TIMEOUT_MS = 90_000; // slower than this is useless anyway, and the PC may be thrashing

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const total = (list, key) => list.reduce((a, t) => a + (t[key] ?? 0), 0);

export const percentFaster = (now, before) => Math.round((now / before - 1) * 100);

/** The run number comes first, so no two prompts share a cached prefix. Subjects differ, as in real use. */
export function chatPrompt(run, size = 'full') {
  return `Run ${run}. ${FILLER.repeat(size === 'light' ? 4 : 16)}\n${TASKS[run % TASKS.length]}`;
}

export function summarise(timings) {
  const drafted = total(timings, 'draft_n');
  return {
    promptTps: median(timings.map((t) => t.prompt_per_second)),
    genTps: median(timings.map((t) => t.predicted_per_second)),
    draftAccepted: drafted ? total(timings, 'draft_n_accepted') / drafted : null,
  };
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer().once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

/** Another program on this port would answer our health check and look like a loaded model. */
function assertPortFree(port) {
  return new Promise((resolve, reject) => {
    const s = net.createServer().once('error', () => reject(new Error(`Port ${port} is already in use. Choose another with --port.`)));
    s.listen(port, '127.0.0.1', () => s.close(resolve));
  });
}

/** Starts the engine and resolves once the model is loaded. `gone` resolves with the reason when the engine ends. */
export async function startServer({ engine, modelPath, args, port }) {
  await assertPortFree(port);
  const child = track(spawn(engine.exe, [
    ...(engine.prefixArgs ?? []),
    '-m', modelPath, '--host', '127.0.0.1', '--port', String(port), '--offline',
    // By default any website open in the browser could use this server and read its state.
    '--cors-origins', 'localhost', '--no-slots',
    // Many engine builds find a graphics card by themselves, so leaving it out has to be said.
    ...(engine.cpuOnly ? ['--device', 'none'] : []),
    ...(args.includes('-np') ? [] : ['-np', '1']), ...args,
  ], { env: engineEnv(engine), windowsHide: true }));
  let log = '';
  const keep = (d) => { log = (log + d).slice(-20_000); };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  let exited = false;
  const reason = () => log.split('\n').filter((l) => /error|failed|out of memory/i.test(l)).slice(-3).join('\n') || log.slice(-500);
  const gone = new Promise((resolve) => {
    child.once('close', () => { exited = true; resolve(reason()); });
    child.once('error', (e) => { exited = true; log += e.message; resolve(reason()); });
  });
  const stop = async () => { if (!exited) child.kill(); await gone; };
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (!exited && Date.now() < deadline) {
    const ok = await fetch(`${url}/health`).then((r) => r.ok, () => false);
    if (ok) return { url, stop, gone, pid: child.pid };
    await Promise.race([gone, new Promise((r) => setTimeout(r, 250))]);
  }
  const timedOut = !exited;
  await stop();
  throw new Error(timedOut ? 'The model took too long to load.' : `The engine stopped while loading.\n${reason()}`);
}

const tooSlow = () => Object.assign(
  new Error(`This PC needs more than ${REPLY_TIMEOUT_MS / 1000} seconds for one short test reply with this model. A smaller model will suit it better.`),
  { tooSlow: true });

async function complete(url, run, tokens, size) {
  const res = await fetch(`${url}/v1/chat/completions`, {
    method: 'POST',
    signal: AbortSignal.timeout(REPLY_TIMEOUT_MS),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      messages: [{ role: 'user', content: chatPrompt(run, size) }],
      max_tokens: tokens, temperature: 0, cache_prompt: false,
      chat_template_kwargs: { enable_thinking: false },
    }),
  }).catch((err) => { throw err.name === 'TimeoutError' ? tooSlow() : err; });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error?.message ?? `Engine answered HTTP ${res.status}`);
  return body.timings;
}

/** How much work one measurement does. A PC without a GPU gets the light one. */
export const benchSize = (hw) => (hw.gpu ? { runs: 3, tokens: 96, size: 'full' } : { runs: 3, tokens: 48, size: 'light' });

/** Loads the model with these arguments and measures it: one warm-up, then the real runs. */
export async function measure({ engine, modelPath, args, runs = 3, tokens = 96, size = 'full' }) {
  const server = await startServer({ engine, modelPath, args, port: await freePort() });
  try {
    await complete(server.url, 0, 8, size);
    const timings = [];
    for (let i = 1; i <= runs; i++) timings.push(await complete(server.url, i, tokens, size));
    return summarise(timings);
  } finally {
    await server.stop();
  }
}
