import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { track } from './processes.js';
import { chatPrompt, freePort, summarise } from './bench.js';

const NO_GPU = { CUDA_VISIBLE_DEVICES: '-1', HIP_VISIBLE_DEVICES: '-1', GGML_VK_VISIBLE_DEVICES: '-1', OLLAMA_VULKAN: '0' };

export function ollamaEnv({ url, useGpu }) {
  return {
    ...process.env,
    OLLAMA_HOST: url,
    OLLAMA_NOPRUNE: '1', // on start Ollama deletes unfinished downloads, which may belong to the user's own Ollama
    ...(useGpu ? {} : NO_GPU),
  };
}

function ollamaExe() {
  const local = path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Ollama', 'ollama.exe');
  return process.platform === 'win32' && fs.existsSync(local) ? local : 'ollama';
}

/** Measures stock Ollama on its own port, with the same prompts and lengths as our benchmark. */
export async function measureOllama({ model, context, useGpu = true, runs = 3, tokens = 96, size = 'full' }) {
  const url = `http://127.0.0.1:${await freePort()}`;
  const child = track(spawn(ollamaExe(), ['serve'], {
    env: ollamaEnv({ url, useGpu }), stdio: 'ignore', windowsHide: true,
  }));
  let failed = null;
  child.once('error', (e) => { failed = e; });
  const post = async (body) => {
    const res = await fetch(`${url}/api/chat`, { method: 'POST', body: JSON.stringify({ model, stream: false, ...body }) });
    const json = await res.json();
    if (json.error) throw new Error(`Ollama: ${json.error}`);
    return json;
  };
  const ask = (run, n) => post({
    think: false,
    messages: [{ role: 'user', content: chatPrompt(run, size) }],
    options: { num_ctx: context, num_predict: n, temperature: 0 },
  });
  try {
    for (let i = 0; ; i++) {
      if (failed) throw new Error('Ollama is not installed, so there is nothing to compare with.');
      if (await fetch(url).then((r) => r.ok, () => false)) break;
      if (i > 120) throw new Error('Ollama did not start.');
      await new Promise((r) => setTimeout(r, 250));
    }
    await ask(0, 8);
    const timings = [];
    for (let i = 1; i <= runs; i++) {
      const r = await ask(i, tokens);
      timings.push({
        prompt_per_second: r.prompt_eval_count / r.prompt_eval_duration * 1e9,
        predicted_per_second: r.eval_count / r.eval_duration * 1e9,
      });
    }
    return summarise(timings);
  } finally {
    // Unload first, otherwise Ollama's own engine process can outlive it and keep the memory.
    await post({ messages: [], keep_alive: 0 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 1500));
    child.kill();
  }
}
