const GB = 1024 ** 3;

// Sizes are the text weights plus image part as listed on ollama.com/library, 31 December 2026. Best first.
const CATALOG = [
  { name: 'qwen3.6:latest', gb: 23, moe: true, shrunkGb: 11.7, note: '35B. Run rigtune shrink on it first' },
  { name: 'qwen3.5:9b-q4_K_M', gb: 6.6, note: '9B' },
  { name: 'qwen3.5:4b-q4_K_M', gb: 3.3, note: '4B, the usual pick for 8 GB RAM' },
  { name: 'gemma4:e2b', gb: 4.6, note: 'comes with a draft model, which makes it quick on a CPU' },
  { name: 'qwen3.5:2b-q4_K_M', gb: 1.9, note: '2B, for simple questions and short texts' },
  { name: 'qwen3.5:0.8b-q8_0', gb: 1.0, note: '0.8B, very small: expect mistakes' },
];
const CPU_LIMIT_GB = 5; // beyond this a CPU alone writes slower than people read
const WORK_GB = 0.7; // context and the engine itself

/** Models that fit this PC with its operating system running, best first. */
export function recommend(hw) {
  const ram = hw.ramBytes / GB;
  const vram = (hw.gpu?.totalMiB ?? 0) / 1024;
  const system = Math.min(5.7, Math.max(2.2, ram * 0.4)); // Windows uses less when there is less
  const ramRoom = ram - system - WORK_GB;
  const room = ramRoom + vram * 0.85;
  return CATALOG.filter((m) => {
    if ((m.shrunkGb ?? m.gb) > room) return false;
    return hw.gpu ? m.moe || m.gb <= Math.max(vram * 0.85, CPU_LIMIT_GB) : !m.moe && m.gb < CPU_LIMIT_GB;
  });
}
