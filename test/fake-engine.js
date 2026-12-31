// Stands in for llama-server, so process handling is tested without a model.
import http from 'node:http';

if (!process.argv.includes('--port')) process.exit(0); // the test runner also loads this file
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
if (process.argv.includes('--crash')) { console.error('error: out of memory'); process.exit(1); }
const missing = process.argv.includes('--die-after-start');
http.createServer((req, res) => {
  if (req.url === '/health') return res.end('ok');
  if (req.url === '/args') return res.end(JSON.stringify(process.argv.slice(2)));
  if (missing) { console.error('error: device lost'); process.exit(7); }
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ choices: [{ message: { content: 'hi' } }], timings: { prompt_per_second: 100, predicted_per_second: 20 } }));
}).listen(Number(arg('--port')), '127.0.0.1');
