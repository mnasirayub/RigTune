import test from 'node:test';
import assert from 'node:assert/strict';
import { QUESTIONS, agreement, isCorrect } from '../src/quality.js';

test('looks for the answer on the final line only, as a whole word', () => {
  assert.equal(isCorrect('12 + 5 is 17\nANSWER: 17', '17'), true);
  assert.equal(isCorrect('I considered 17.\nANSWER: 170', '17'), false);
  assert.equal(isCorrect('no final line, 17', '17'), false);
});

test('accepts harmless formatting around the answer', () => {
  assert.equal(isCorrect('**ANSWER: Canberra.**', 'canberra'), true);
  assert.equal(isCorrect('ANSWER: 1,081', '1081'), true);
});

test('has enough distinct questions to notice damage', () => {
  assert.ok(new Set(QUESTIONS.map(([q]) => q)).size >= 24);
});

test('agreement is the share of positions where both models pick the same next token', () => {
  assert.equal(agreement([[1, 2, 3], [4]], [[1, 9, 3], [4]]), 0.75);
});

test('accepts the usual ways of writing a correct answer', () => {
  for (const [reply, expected] of [
    ['x=15', '15'], ['72km/h', '72'], ['\\boxed{15}', '15'], ['O(log n) (logarithmic)', 'logarithmic'], ['Yes, they are', 'yes'], ['9.9', '9.9'],
  ]) assert.equal(isCorrect(`ANSWER: ${reply}`, expected), true, reply);
  assert.equal(isCorrect('ANSWER: Dostoyevsky', QUESTIONS.find(([q]) => q.includes('Punishment'))[1]), true);
});

test('still refuses answers that only look similar', () => {
  for (const [reply, expected] of [['-15', '15'], ['x=-15', '15'], ['15.5', '15'], ['9.95', '9.9'], ['19.9', '9.9'], ['objects', 'object']]) {
    assert.equal(isCorrect(`ANSWER: ${reply}`, expected), false, reply);
  }
});
