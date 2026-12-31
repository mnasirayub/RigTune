/** Sends a chat and reads the reply as it is written. Streaming also avoids fetch's limit on long silent requests. */
export async function streamChat(url, messages, onText = () => {}) {
  const lost = () => { throw new Error('The engine stopped in the middle of the reply, or cannot be reached.'); };
  const res = await fetch(`${url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages, stream: true, chat_template_kwargs: { enable_thinking: false } }),
  }).catch(lost);
  if (!res.ok) throw new Error(`Engine answered HTTP ${res.status}: ${await res.text()}`);
  let text = '';
  let pending = '';
  let finish = null;
  let timings;
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data: {')) continue;
      const event = JSON.parse(line.slice(6));
      if (event.error) throw new Error(event.error.message);
      timings = event.timings ?? timings;
      const choice = event.choices?.[0];
      finish = choice?.finish_reason ?? finish;
      const piece = choice?.delta?.content;
      if (piece) {
        text += piece;
        onText(piece);
      }
    }
  }
  if (!finish) lost();
  return { text, tokens: timings?.predicted_n ?? 0, finish, tokensPerSecond: timings?.predicted_per_second ?? null };
}
