// Run by CI, not by npm test: downloads the real engine (about 30 MB) and starts it once.
import { fileURLToPath } from 'node:url';
import { installEngine } from '../src/engine.js';

if (process.argv[1] === fileURLToPath(import.meta.url) && !process.env.NODE_TEST_CONTEXT) {
  console.log(await installEngine({ gpu: null, log: console.log }));
}
