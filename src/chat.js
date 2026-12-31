import readline from 'node:readline';

/** Terminal chat loop. reply(messages) prints the answer and returns its text. An error marked `fatal` ends the chat. */
export async function chat({ input, output, reply, onInterrupt = () => process.exit(130) }) {
  const rl = readline.createInterface({ input, output });
  let closed = false;
  rl.once('close', () => { closed = true; });
  rl.on('SIGINT', onInterrupt); // in a terminal readline takes Ctrl+C for itself
  // Piped input can end while a reply is still being written; prompting then would throw.
  const prompt = () => { if (!closed) rl.prompt(); };
  let messages = [];
  rl.setPrompt('\n> ');
  prompt();
  for await (const line of rl) {
    if (line.trim() === '/exit') break;
    if (line.trim() === '/clear') {
      messages = [];
    } else if (line.trim()) {
      const next = [...messages, { role: 'user', content: line }];
      try {
        messages = [...next, { role: 'assistant', content: await reply(next) }];
      } catch (err) {
        if (err.fatal) {
          rl.close();
          throw err;
        }
        output.write(`\nNo reply: ${err.message}\nIf the conversation got too long, /clear starts a new one.`);
      }
    }
    prompt();
  }
  rl.close();
}
