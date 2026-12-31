import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { freePort, measure, startServer } from '../src/bench.js';
import { fakeEngine } from './helpers.js';

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('starts the engine, measures it and stops it', async () => {
  const r = await measure({ engine: fakeEngine, modelPath: 'm', args: [] });
  assert.deepEqual(r, { promptTps: 100, genTps: 20, draftAccepted: null });
});

test('keeps websites away from the local API and hides other conversations', async () => {
  const s = await startServer({ engine: fakeEngine, modelPath: 'm', args: [], port: await freePort() });
  const args = await (await fetch(`${s.url}/args`)).json();
  await s.stop();
  assert.equal(args[args.indexOf('--cors-origins') + 1], 'localhost');
  assert.ok(args.includes('--no-slots'));
  assert.equal(args[args.indexOf('--host') + 1], '127.0.0.1');
});

test('refuses a busy port instead of talking to whatever is listening there', async () => {
  const other = http.createServer((q, r) => r.end('ok'));
  await new Promise((r) => other.listen(0, '127.0.0.1', r));
  const { port } = other.address();
  await assert.rejects(startServer({ engine: fakeEngine, modelPath: 'm', args: [], port }), new RegExp(`${port}.*in use`));
  other.close();
});

test('passes on why the engine stopped while loading', async () => {
  await assert.rejects(startServer({ engine: fakeEngine, modelPath: 'm', args: ['--crash'], port: await freePort() }), /out of memory/);
});

test('does not leave the engine running when RigTune itself exits', async () => {
  const code = `import { startServer, freePort } from ${JSON.stringify(new URL('../src/bench.js', import.meta.url).href)};
    import { fakeEngine } from ${JSON.stringify(new URL('./helpers.js', import.meta.url).href)};
    const s = await startServer({ engine: fakeEngine, modelPath: 'm', args: [], port: await freePort() });
    console.log(s.pid); process.exit(3);`;
  const parent = spawn(process.execPath, ['--input-type=module', '-e', code]);
  let out = '';
  parent.stdout.on('data', (d) => { out += d; });
  await once(parent, 'close');
  const pid = Number(out);
  assert.ok(pid > 0, 'the engine should have started');
  for (let i = 0; i < 40 && alive(pid); i++) await sleep(50);
  assert.equal(alive(pid), false);
});

test('without a graphics card, tells the engine not to use one it finds by itself', async () => {
  const argsWith = async (engine) => {
    const s = await startServer({ engine, modelPath: 'm', args: [], port: await freePort() });
    const args = await (await fetch(`${s.url}/args`)).json();
    await s.stop();
    return args;
  };
  const cpu = await argsWith({ ...fakeEngine, cpuOnly: true });
  assert.equal(cpu[cpu.indexOf('--device') + 1], 'none');
  assert.ok(!(await argsWith(fakeEngine)).includes('--device'));
});

test('tells why the engine stopped after it was running', async () => {
  const s = await startServer({ engine: fakeEngine, modelPath: 'm', args: ['--die-after-start'], port: await freePort() });
  await fetch(`${s.url}/v1/chat/completions`, { method: 'POST', body: '{}' }).catch(() => {});
  assert.match(await s.gone, /device lost/);
});
