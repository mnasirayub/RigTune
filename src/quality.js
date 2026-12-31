// A quick smoke test for damage after shrinking. It is not a full benchmark.
import { chatPrompt, freePort, startServer } from './bench.js';

export const QUESTIONS = [
  ['What is 47 * 23?', '1081'],
  ['What is 1000 - 387 + 58?', '671'],
  ['What is 15% of 240?', '36'],
  ['A train covers 180 km in 2.5 hours. What is its speed in km/h?', '72'],
  ['What is the next number: 2, 6, 12, 20, 30?', '42'],
  ['Solve for x: 3x + 7 = 52.', '15'],
  ['What is 2 to the power 13?', '8192'],
  ['What is the greatest common divisor of 84 and 126?', '42'],
  ['Pens cost 3 for 45 rupees. How many rupees do 11 pens cost?', '165'],
  ['What is the sum of the integers from 1 to 40?', '820'],
  ['Ali is twice as old as Sara. In 6 years their ages add up to 48. How old is Ali now?', '24'],
  ['How many minutes are there between 9:47 and 13:05 on the same day?', '198'],
  ['What is the capital of Australia?', 'canberra'],
  ['Which chemical element has the symbol W? One word.', ['tungsten', 'wolfram']],
  ['In which year did the Berlin Wall fall?', '1989'],
  ['Who wrote "Crime and Punishment"? Surname only.', ['dostoevsky', 'dostoyevsky', 'dostoievski']],
  ['Which planet has the shortest day in the solar system? One word.', 'jupiter'],
  ['What is the capital of Kazakhstan? One word.', 'astana'],
  ['In Python, what does len(set([1, 2, 2, 3, 3, 3])) return?', '3'],
  ['In Python, what does "abcdef"[1:4] evaluate to? Give the characters without quotes.', 'bcd'],
  ['In JavaScript, what does typeof null return? One word without quotes.', 'object'],
  ['What is hexadecimal 0xFF in decimal?', '255'],
  ['In Python, what does sum(i for i in range(10) if i % 3 == 0) return?', '18'],
  ['What is the worst-case time complexity class of binary search? Answer "logarithmic", "linear" or "quadratic".', 'logarithmic'],
  ['Reverse the word "planet".', 'tenalp'],
  ['All bloops are razzies and all razzies are lazzies. Are all bloops lazzies? yes or no.', 'yes'],
  ['Translate the German word "Schmetterling" into English. One word.', 'butterfly'],
  ['Which is larger, 9.11 or 9.9?', '9.9'],
];

export function isCorrect(reply, expected) {
  const last = reply.match(/ANSWER:(.*)/gi)?.at(-1);
  if (!last) return false;
  // Whole words and whole numbers, so "x=15", "72km/h" and "(yes)" count, but "-15" and "15.5" are not 15.
  const given = last.slice(7).toLowerCase().replace(/(\d),(?=\d{3})/g, '$1').match(/-?\d+(\.\d+)?|[a-z]+/g) ?? [];
  return [expected].flat().some((e) => given.includes(e));
}

export function agreement(reference, other) {
  const a = reference.flat();
  const b = other.flat();
  return a.filter((token, i) => token === b[i]).length / a.length;
}

const post = async (url, body) => {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error?.message ?? `Engine answered HTTP ${res.status}`);
  return json;
};

/** Greedy replies as token ids, to four different tasks. This is the yardstick for nextTokens. */
async function referenceReplies(url, length = 80) {
  const replies = [];
  for (let run = 0; run < 4; run++) {
    const messages = [{ role: 'user', content: chatPrompt(run).split('\n').at(-1) }];
    const { prompt } = await post(`${url}/apply-template`, { messages, chat_template_kwargs: { enable_thinking: false } });
    const { tokens: promptTokens } = await post(`${url}/tokenize`, { content: prompt, add_special: true, parse_special: true });
    const { tokens } = await post(`${url}/completion`, { prompt: promptTokens, n_predict: length, temperature: 0, return_tokens: true });
    replies.push({ promptTokens, tokens });
  }
  return replies;
}

/** At every position of the reference text, the token this model would have picked itself. */
async function nextTokens(url, replies) {
  const picks = [];
  for (const { promptTokens, tokens } of replies) {
    const row = [];
    for (let i = 0; i < tokens.length; i++) {
      const prompt = [...promptTokens, ...tokens.slice(0, i)];
      const r = await post(`${url}/completion`, { prompt, n_predict: 1, temperature: 0, return_tokens: true, cache_prompt: true });
      row.push(r.tokens[0]);
    }
    picks.push(row);
  }
  return picks;
}

/** With `reference` replies from the original model, also measures how often this one agrees. */
export async function checkQuality({ engine, modelPath, args, reference }) {
  const server = await startServer({ engine, modelPath, args, port: await freePort() });
  try {
    const wrong = [];
    for (const [question, expected] of QUESTIONS) {
      const res = await fetch(`${server.url}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: `${question}\nThink briefly, then end with one line: ANSWER: <answer>` }],
          max_tokens: 400, temperature: 0, chat_template_kwargs: { enable_thinking: false },
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error?.message ?? `Engine answered HTTP ${res.status}`);
      if (!isCorrect(body.choices[0].message.content ?? '', expected)) wrong.push(question);
    }
    const agrees = reference
      ? agreement(reference.map((r) => r.tokens), await nextTokens(server.url, reference)) : null;
    const replies = reference ?? await referenceReplies(server.url);
    return { total: QUESTIONS.length, correct: QUESTIONS.length - wrong.length, wrong, agrees, replies };
  } finally {
    await server.stop();
  }
}
