# RigTune

[![CI](https://github.com/mnasirayub/RigTune/actions/workflows/ci.yml/badge.svg)](https://github.com/mnasirayub/RigTune/actions/workflows/ci.yml)
[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue.svg)](LICENSE)
[![Node 22 or newer](https://img.shields.io/badge/node-22%2B-brightgreen.svg)](https://nodejs.org)

**Run local AI models as fast as your PC allows.** RigTune tries settings on your own hardware, keeps the fastest and
uses them from then on. It runs GGUF files and models you pulled with [Ollama](https://ollama.com), and it has no
dependencies.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/speed-dark.svg">
  <img src="docs/speed-light.svg" width="760" alt="Reply speed of Qwen 3.6 35B on one laptop, best run of each. Ollama with the original file: 32.9 tokens per second. RigTune with a 2-bit copy and RAM limited to 12 GB: 43.4. RigTune with a 3-bit copy: 58.5.">
</picture>

A 35B model on an 8 GB laptop card writes about **1.8 times as fast as with Ollama**, best run against best run. Most of
that gain comes from a smaller copy of the model, which RigTune makes for you. [All results](#results) and
[what the copy costs in quality](#what-a-smaller-copy-costs) are below.

## Quick start

You need [Node](https://nodejs.org) 22 or newer. [Ollama](https://ollama.com/download) is recommended, because RigTune
uses the engine inside it. Without Ollama, RigTune downloads a llama.cpp build of about 30 MB.

```
git clone https://github.com/mnasirayub/RigTune.git
cd RigTune
npm link
```

```
rigtune recommend                 # models that suit this PC
rigtune run gemma4:e2b            # chat with a model you pulled with Ollama
rigtune run path/to/model.gguf    # or with any GGUF file
```

The first run with a model measures settings: about 4 minutes for a small model, 10 to 15 for a 35B one. Close other
programs and plug in the charger first. `--no-tune` skips it.

## What can my PC run?

`rigtune recommend` answers this for your PC. Its picks for common sizes, calculated from memory use:

| RAM | Graphics card | Largest model it suggests |
|---|---|---|
| 4 GB | none | Qwen 3.5 0.8B |
| 6 GB | none | Qwen 3.5 2B |
| 8 GB | none | Qwen 3.5 4B |
| 8 GB | 8 GB | Qwen 3.5 9B |
| 12 GB or more | 8 GB | **Qwen 3.6 35B**, after `rigtune shrink` |

Two low-end cases were measured. The 35B model ran at 40.6-43.4 tokens per second with RAM limited to 12 GB. Without a
graphics card, `gemma4:e2b` ran at 19.9-22.8 tokens per second.

## Commands

| Command | What it does |
|---|---|
| `rigtune run <model>` | Chat in the terminal |
| `rigtune serve <model>` | OpenAI-compatible API on `http://127.0.0.1:8080/v1` |
| `rigtune batch <model> prompts.txt` | Answers a file with one prompt per line, and continues where it stopped |
| `rigtune shrink <model>` | Writes a smaller copy of a mixture-of-experts model. The original is never changed |
| `rigtune check <model> --with <copy>` | Shows what the copy costs in quality |
| `rigtune compare <model> --with <copy>` | Measures Ollama against RigTune on your PC |
| `rigtune tune <model>` | Measures the settings again |
| `rigtune recommend`, `list`, `info` | Models for this PC, models you have, details of one model |

`rigtune --help` lists every option. To fit a big model on a small PC:

```
rigtune shrink qwen3.6 --for-ram 12 --out small.gguf    # the most precise copy a 12 GB PC can hold
rigtune check qwen3.6 --with small.gguf
rigtune run small.gguf
```

## Results

One laptop: i7-13620H, 24 GB RAM, RTX 5050 Laptop with 8 GB, Windows 11, Ollama 0.40.16. All speeds are in tokens per
second.

### Against Ollama

| Qwen 3.6 35B | Reading the prompt | Writing the reply |
|---|---|---|
| Ollama, original file (22.3 GB), its best run | 272 | 32.9 |
| RigTune, 3-bit copy (14.7 GB), five runs | 452-498 | 52.6-58.5 |
| RigTune, 2-bit copy (11.7 GB), RAM limited to 12 GB, two runs | 349-367 | 40.6-43.4 |

The files differ, so this is not only a contest of settings. With the original file in both, RigTune finished a whole
answer 14% sooner.

**Small models that fit in graphics memory are slightly faster in Ollama.** RigTune does need less memory there:

| gemma4:e2b | Ollama | RigTune |
|---|---|---|
| Reply on the graphics card | **185** | 169 |
| Reply on the CPU only | **22.1-25.1** | 19.9-22.8 |
| Memory the engine cannot give back, CPU only | 5.25 GB | **1.17 GB** |

### What a smaller copy costs

| Copy | Quick questions right | Same next word piece as the original |
|---|---|---|
| Original | 25 of 28 | 100% |
| 3-bit | 27 of 28 | 94% |
| 2-bit | 27 of 28 | 88% |

The questions are too easy to show the loss; the last column does show it. Try a copy on your own work before relying on
it.

### Against AirLLM

[AirLLM](https://github.com/lyogavin/airllm) solves another problem: it runs models far too big for the PC by loading them
from disk one layer at a time.

| | RigTune | AirLLM |
|---|---|---|
| Aim | Speed, with a model that fits in RAM and graphics memory together | Very large models in as little as 4 GB of graphics memory |
| Published speed | 52.6-58.5 tokens per second, Qwen 3.6 35B, measured here | [About 5 to 35 seconds per token](https://dev.to/arshtechpro/airllm-runs-a-70b-model-on-a-4gb-gpu-its-true-and-thats-not-the-interesting-part-hha), a 70B model on a fast SSD, reported by others |
| Model files | GGUF | Hugging Face models |
| Weights | Quantised | Full precision, or compressed to 8 or 4 bits |

These are different models on different PCs, so they do not give a "times faster" number. For chat, RigTune is the one that
answers at reading speed. For a model that does not fit in your memory at all, AirLLM is worth a look.

## Limits

- **Tested with models on one laptop only.** AMD and Intel cards, Linux, macOS and old PCs are supported in the code but
  have not been tried with a model. [Reports are welcome.](CONTRIBUTING.md)
- Any GGUF model the engine supports will load, but one far bigger than your memory stays slow. DeepSeek V4-Flash is
  82.5 GB at its smallest and GLM-5 is 176 GB. On this laptop that would mean less than one token per second.
- `shrink` works on mixture-of-experts models only, and the copy cannot read images.
- `run`, `serve` and `batch` are text only. Embedding models are refused.
- A system prompt or adapter added in an Ollama Modelfile is not applied. RigTune says so when it finds one.
- AMD and Intel cards are recognised by name (Radeon RX and Pro, Arc A and B series). On Linux this needs `lspci`. With
  several cards, settings are chosen from the first one.

## When something goes wrong

| What you see | What to do |
|---|---|
| "lighter, slower settings" | RAM is short. Close programs until the amount named in the message is free. |
| "Windows security policy blocked the downloaded engine" | Install Ollama. Its engine is signed. |
| Everything is slow on a laptop | Plug in the charger, then run `rigtune tune <model>` again. |
| Slower after an Ollama or driver update | Run `rigtune tune <model>` again. |
| "This PC needs more than 90 seconds" | The model is too big for this PC. It still runs, slowly. `rigtune recommend` lists better fits. |
| No Ollama models found on Linux | Run `sudo usermod -aG ollama $USER` and log in again, or set `OLLAMA_MODELS`. |
| "Port 8080 is already in use" | `rigtune serve <model> --port 8081` |

## How it works

RigTune starts `llama-server` from [llama.cpp](https://github.com/ggml-org/llama.cpp) with different settings and times
real replies on different subjects. It tries:

- how much of the model goes on the graphics card
- batch size and CPU threads
- a draft model, if there is one
- for mixture-of-experts models, a cache that keeps often-used experts in graphics memory

The closest candidates are measured twice. Before each start RigTune checks free RAM, and it falls back to lighter
settings when the tuned ones no longer fit.

Prompts and replies stay on your PC. Files are kept in `~/.rigtune`: measured settings, the downloaded engine, and copies
made without `--out`. Set `RIGTUNE_ENGINE_DIR` to use your own llama.cpp build.

## Contributing

Bug reports and measurements from other hardware help most. See [CONTRIBUTING.md](CONTRIBUTING.md), and
[SECURITY.md](SECURITY.md) for reporting a vulnerability.

## License

[GPL-3.0](LICENSE). llama.cpp and Ollama are separate projects under the MIT license. Models have licenses of their own.
