# Contributing

You need Node 22 or newer. There are no packages to install.

```
npm test
```

The tests use small generated files and a stand-in engine, so they need no model, GPU or network.

- Write a failing test before a fix or a feature.
- Keep the project free of dependencies.
- A new engine setting needs measurements, not only a reason why it should help. Say which PC and model you used,
  alternate the old and new setting, and repeat each at least twice. Many plausible settings turned out slower.
- Reports from other hardware are very welcome, above all AMD, Intel, Linux, macOS and PCs with 4 to 8 GB of RAM.
  Attach the output of `rigtune info` and `rigtune tune`.

To move to a newer llama.cpp build, change `BUILD` and `CHECKSUMS` in `src/engine.js`, then run `rigtune compare` on a
real model. Check that the new build still has every flag in `NEEDED_FLAGS`.
