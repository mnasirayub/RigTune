import test from 'node:test';
import assert from 'node:assert/strict';
import { ollamaEnv } from '../src/ollama.js';
import { summarise, chatPrompt, percentFaster } from '../src/bench.js';

const run = (p, g, extra) => ({ prompt_per_second: p, predicted_per_second: g, ...extra });

test('uses the median so one slow run does not decide the result', () => {
  const s = summarise([run(200, 30), run(210, 5), run(190, 31)]);
  assert.equal(s.promptTps, 200);
  assert.equal(s.genTps, 30);
});

test('reports how many drafted tokens were accepted', () => {
  const s = summarise([run(1, 1, { draft_n: 100, draft_n_accepted: 80 }), run(1, 1, { draft_n: 100, draft_n_accepted: 60 })]);
  assert.equal(s.draftAccepted, 0.7);
});

test('benchmark prompts differ per run so the cache cannot help', () => {
  assert.notEqual(chatPrompt(1), chatPrompt(2));
});

test('states speed-up as percent faster', () => {
  assert.equal(percentFaster(45, 30), 50);
  assert.equal(percentFaster(27, 30), -10);
});

test('each run asks about another subject, so a warm expert cache cannot flatter the result', () => {
  const lastLine = (run) => chatPrompt(run).split('\n').at(-1);
  assert.equal(new Set([0, 1, 2, 3].map(lastLine)).size, 4);
});

test('the light benchmark uses a much shorter prompt, so a slow CPU finishes in reasonable time', () => {
  assert.ok(chatPrompt(1, 'light').length < chatPrompt(1).length / 3);
});

test('a second Ollama never cleans up downloads the first one is still making', () => {
  assert.equal(ollamaEnv({ url: 'http://x', useGpu: true }).OLLAMA_NOPRUNE, '1');
  assert.equal(ollamaEnv({ url: 'http://x', useGpu: false }).CUDA_VISIBLE_DEVICES, '-1');
});
