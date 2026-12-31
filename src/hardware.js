import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

const GB = 1024 ** 3;
const list = (v) => (v === null || v === undefined ? [] : Array.isArray(v) ? v : [v]);
const output = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', timeout: 20_000, windowsHide: true }).stdout ?? '';

export function parseNvidiaSmi(text) {
  const m = text.split('\n')[0].match(/^(.+), (\d+), (\d+)\s*$/);
  return m && { vendor: 'nvidia', name: m[1], totalMiB: Number(m[2]), freeMiB: Number(m[3]) };
}

const toMiB = (bytes) => (Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes / 1024 ** 2) : null);

export function parseWindowsInfo(json) {
  const o = JSON.parse(json);
  return {
    cores: list(o.cores).reduce((a, b) => a + b, 0),
    ramSticks: list(o.sticks).length,
    gpus: list(o.gpus).map((name) => ({ name, totalMiB: toMiB(list(o.vram).find((v) => v.name === name)?.bytes) })),
    onBattery: list(o.battery)[0] === 1, // Win32_Battery: 1 means discharging
  };
}

const DISPLAY_DRIVERS = 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*';

function windowsInfo() {
  const script = '@{cores=(Get-CimInstance Win32_Processor).NumberOfCores;'
    + 'sticks=(Get-CimInstance Win32_PhysicalMemory).Capacity;'
    + 'battery=(Get-CimInstance Win32_Battery).BatteryStatus;'
    + 'gpus=(Get-CimInstance Win32_VideoController).Name;'
    // Win32_VideoController itself stops counting at 4 GB, so the size comes from the driver's registry key.
    + `vram=@(Get-ItemProperty '${DISPLAY_DRIVERS}' -ErrorAction SilentlyContinue | ForEach-Object `
    + "{@{name=$_.DriverDesc;bytes=$_.'HardwareInformation.qwMemorySize'}})}|ConvertTo-Json -Compress -Depth 4";
  try { return parseWindowsInfo(output('powershell.exe', ['-NoProfile', '-Command', script])); } catch { return null; }
}

function linuxCores() {
  try {
    const ids = fs.readFileSync('/proc/cpuinfo', 'utf8').split('\n\n')
      .map((b) => `${b.match(/physical id\s*:\s*(\d+)/)?.[1]}/${b.match(/core id\s*:\s*(\d+)/)?.[1]}`)
      .filter((id) => !id.includes('undefined'));
    return new Set(ids).size || null;
  } catch { return null; }
}

/** Graphics chips in lspci output. vramBySlot holds the MiB the driver reports, where it does. */
export function parseLspci(text, vramBySlot = {}) {
  return text.split('\n').map((line) => line.match(/^(\S+) (?:VGA compatible|3D|Display) controller: (.+?)(?: \(rev \w+\))?$/))
    .filter(Boolean)
    .map(([, slot, full]) => ({
      name: full.match(/\[([^\]]+)\]$/)?.[1] ?? full,
      totalMiB: vramBySlot[slot.length < 12 ? `0000:${slot}` : slot] ?? null,
    }));
}

function linuxGpus() {
  const root = '/sys/bus/pci/devices';
  const vram = {};
  try {
    for (const slot of fs.readdirSync(root)) {
      const file = `${root}/${slot}/mem_info_vram_total`; // written by the AMD driver
      if (fs.existsSync(file)) vram[slot] = toMiB(Number(fs.readFileSync(file, 'utf8')));
    }
  } catch { /* no PCI bus, as in some containers */ }
  return parseLspci(output('lspci', []), vram);
}

/** Only separate Radeon/Arc cards count: integrated graphics rarely beat the CPU, and some share these names. */
export function otherGpu(gpus) {
  const isRadeon = ({ name }) => /radeon(\(tm\))? (rx|pro)/i.test(name) && !/vega \d+ graphics/i.test(name);
  const isArc = ({ name }) => /\barc\b.*\b(a\d{2,3}m?|b[5-7]\d{1,2})\b/i.test(name); // Arc 140V or B390 are built into the CPU
  const gpu = gpus.find((g) => isRadeon(g) || isArc(g));
  return gpu ? { vendor: isRadeon(gpu) ? 'amd' : 'intel', ...gpu } : null;
}

export function detectHardware() {
  const cpus = os.cpus();
  const win = process.platform === 'win32' ? windowsInfo() : null;
  const appleGpu = process.platform === 'darwin' && process.arch === 'arm64'
    ? { vendor: 'apple', name: 'Apple GPU', totalMiB: null } : null;
  return {
    cpu: cpus[0]?.model.trim() ?? 'unknown CPU',
    threads: cpus.length,
    cores: win?.cores || linuxCores() || Math.max(1, Math.floor(cpus.length / 2)),
    ramBytes: os.totalmem(),
    freeRamBytes: os.freemem(),
    ramSticks: win?.ramSticks ?? null,
    onBattery: win?.onBattery ?? false,
    gpu: parseNvidiaSmi(output('nvidia-smi', ['--query-gpu=name,memory.total,memory.free', '--format=csv,noheader,nounits']))
      ?? otherGpu(win?.gpus ?? (process.platform === 'linux' ? linuxGpus() : [])) ?? appleGpu,
  };
}

export function powerAdvice(hw) {
  return hw.onBattery ? ['This laptop is on battery, which slows the CPU and GPU a lot. Plug in the charger, above all before tuning.'] : [];
}

/** What software cannot fix, said plainly. */
export function memoryAdvice(model, hw) {
  const vram = (hw.gpu?.totalMiB ?? 0) * 1024 ** 2;
  const notes = [];
  if (model.weightBytes > hw.ramBytes * 0.85 + vram) {
    notes.push(`The model (${(model.weightBytes / GB).toFixed(1)} GB) does not fit in RAM and VRAM together, so it will read `
      + 'from disk and be slow. A smaller quant of the same model will help more than any setting.');
  }
  if (hw.ramSticks === 1 && model.weightBytes > vram * 0.9) {
    notes.push('This PC has one RAM stick. Part of this model runs from RAM, and a second matching stick '
      + 'can nearly double memory speed.');
  }
  return notes;
}
