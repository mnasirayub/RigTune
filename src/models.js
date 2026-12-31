import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LINUX_SERVICE_DIR = '/usr/share/ollama/.ollama/models';

/** On Linux, Ollama usually runs as a system service with a home folder of its own. */
export function defaultOllamaDir({ env = process.env, platform = process.platform, home = os.homedir(), service = LINUX_SERVICE_DIR } = {}) {
  if (env.OLLAMA_MODELS) return env.OLLAMA_MODELS;
  const own = path.join(home, '.ollama', 'models');
  const useService = platform === 'linux' && !fs.existsSync(path.join(own, 'manifests')) && fs.existsSync(service);
  return useService ? service : own;
}

function accessHint() {
  if (process.platform !== 'linux' || !fs.existsSync('/usr/share/ollama') || fs.existsSync(LINUX_SERVICE_DIR)) return '';
  return '\nOllama keeps its models in a folder you may not read. Run "sudo usermod -aG ollama $USER" and log in again.';
}

// What a customised model can carry. RigTune runs the plain weights, so the user has to know.
const NOT_APPLIED = { adapter: 'adapter', system: 'system prompt', messages: 'example messages' };

function manifestFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name));
}

/** Models already pulled with Ollama; their weights are plain GGUF files. */
export function listOllamaModels(root = defaultOllamaDir()) {
  const base = path.join(root, 'manifests');
  const models = [];
  for (const file of manifestFiles(base)) {
    let manifest;
    try { manifest = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
    const find = (kind) => manifest.layers?.find((l) => l.mediaType === `application/vnd.ollama.image.${kind}`);
    const blob = (l) => path.join(root, 'blobs', l.digest.replace(':', '-'));
    const layer = find('model');
    const draft = find('draft');
    if (!layer) continue;
    const ignored = Object.entries(NOT_APPLIED).filter(([kind]) => find(kind)).map(([, name]) => name);
    const parts = path.relative(base, file).split(path.sep);
    const tag = parts.pop();
    const repo = parts.slice(parts[1] === 'library' ? 2 : parts[0] === 'registry.ollama.ai' ? 1 : 0).join('/');
    models.push({
      name: `${repo}:${tag}`,
      path: blob(layer),
      bytes: layer.size,
      ...(draft ? { draftPath: blob(draft) } : {}),
      ...(ignored.length ? { ignored } : {}),
    });
  }
  return models.sort((a, b) => a.name.localeCompare(b.name));
}

/** Accepts a file path or an Ollama model name. */
export function resolveModel(ref, { ollamaDir = defaultOllamaDir() } = {}) {
  if (fs.existsSync(ref) && fs.statSync(ref).isFile()) {
    if (/\.(safetensors|bin|pt|pth)$/i.test(ref)) {
      throw new Error(
        `${ref} is not GGUF. Convert it first with llama.cpp's convert_hf_to_gguf.py, `
        + 'or download a ready-made GGUF of the same model.');
    }
    const full = path.resolve(ref);
    return { name: path.basename(full).replace(/\.gguf$/i, ''), path: full, isFile: true };
  }
  const models = listOllamaModels(ollamaDir);
  const wanted = ref.includes(':') ? ref : `${ref}:latest`;
  const hit = models.find((m) => m.name === wanted);
  if (hit) return hit;
  const known = models.map((m) => `  ${m.name}`).join('\n') || '  (none)';
  throw new Error(`No file or Ollama model called "${ref}". Ollama models found:\n${known}${accessHint()}`);
}
