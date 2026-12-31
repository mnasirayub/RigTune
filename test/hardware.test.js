import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNvidiaSmi, parseWindowsInfo, memoryAdvice, otherGpu, parseLspci, powerAdvice } from '../src/hardware.js';

const GB = 1024 ** 3;

test('reads name and memory from nvidia-smi', () => {
  assert.deepEqual(parseNvidiaSmi('NVIDIA GeForce RTX 5050 Laptop GPU, 8151, 7910\r\n'),
    { vendor: 'nvidia', name: 'NVIDIA GeForce RTX 5050 Laptop GPU', totalMiB: 8151, freeMiB: 7910 });
});

test('an nvidia-smi error message is not mistaken for a GPU', () => {
  assert.equal(parseNvidiaSmi('NVIDIA-SMI has failed because it could not communicate with the driver'), null);
});

test('reads cores and RAM sticks on Windows, one stick or several', () => {
  const one = parseWindowsInfo('{"cores":10,"sticks":25769803776,"gpus":"Intel(R) UHD Graphics"}');
  assert.deepEqual(one, { cores: 10, ramSticks: 1, gpus: [{ name: 'Intel(R) UHD Graphics', totalMiB: null }], onBattery: false });
  assert.equal(parseWindowsInfo('{"cores":4,"sticks":[1,2],"gpus":["a","b"]}').ramSticks, 2);
});

test('reads the graphics memory Windows drivers report', () => {
  const info = parseWindowsInfo('{"cores":8,"sticks":1,"gpus":["AMD Radeon RX 7800 XT"],"vram":[{"name":"AMD Radeon RX 7800 XT","bytes":17163091968},{"name":"x","bytes":null}]}');
  assert.equal(otherGpu(info.gpus).totalMiB, 16368);
});

test('finds AMD and Intel cards on Linux', () => {
  const text = '00:02.0 VGA compatible controller: Intel Corporation AlderLake-S GT1 (rev 0c)\n'
    + '03:00.0 VGA compatible controller: Advanced Micro Devices, Inc. [AMD/ATI] Navi 32 [Radeon RX 7700 XT / 7800 XT] (rev c8)\n'
    + '04:00.0 Audio device: Advanced Micro Devices, Inc. [AMD/ATI] Navi 31 [Radeon RX 7900] HDMI';
  const gpus = parseLspci(text, { '0000:03:00.0': 16368 });
  assert.equal(gpus.length, 2);
  assert.deepEqual([otherGpu(gpus).vendor, otherGpu(gpus).totalMiB], ['amd', 16368]);
});

test('warns when the model is bigger than RAM and VRAM together', () => {
  const notes = memoryAdvice({ weightBytes: 40 * GB }, { ramBytes: 16 * GB, gpu: { totalMiB: 8192 }, ramSticks: 2 });
  assert.match(notes.join('\n'), /smaller quant/i);
});

test('points out a single RAM stick only when the model spills out of VRAM', () => {
  const hw = { ramBytes: 24 * GB, gpu: { totalMiB: 8192 }, ramSticks: 1 };
  assert.match(memoryAdvice({ weightBytes: 20 * GB }, hw).join('\n'), /one RAM stick/i);
  assert.deepEqual(memoryAdvice({ weightBytes: 3 * GB }, hw), []);
});

test('notices a laptop running on battery, and warns because it slows everything down', () => {
  const info = (battery) => parseWindowsInfo(`{"cores":4,"sticks":1,"gpus":"a","battery":${battery}}`).onBattery;
  assert.equal(info(1), true);
  assert.equal(info(2), false);
  assert.equal(info(null), false);
  assert.match(powerAdvice({ onBattery: true }).join(), /charger/i);
  assert.deepEqual(powerAdvice({ onBattery: false }), []);
});

test('recognises separate cards but not integrated graphics', () => {
  const vendor = (...names) => otherGpu(names.map((name) => ({ name, totalMiB: null })))?.vendor;
  for (const name of ['AMD Radeon RX 6600', 'AMD Radeon(TM) RX 7600', 'Radeon RX Vega 64', 'AMD Radeon Pro W6600']) assert.equal(vendor(name), 'amd', name);
  for (const name of ['Intel(R) Arc(TM) A750 Graphics', 'Intel(R) Arc(TM) B580 Graphics', 'Intel(R) Arc(TM) Pro B50 Graphics']) assert.equal(vendor(name), 'intel', name);
  for (const name of ['Intel(R) UHD Graphics', 'AMD Radeon(TM) Graphics', 'Intel(R) Arc(TM) Graphics', 'Intel(R) Arc(TM) 140V GPU (16GB)',
    'Intel(R) Arc(TM) B390 GPU', 'AMD Radeon RX Vega 10 Graphics', 'AMD Radeon(TM) RX Vega 11 Graphics']) assert.equal(vendor(name), undefined, name);
});
