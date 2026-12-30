import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from '../site/js/calc.js';

test('does the sums a player would type', () => {
  for (const [text, value] of [
    ['85k/8*0.5', 5312.5], ['2+3*4', 14], ['(2+3)×4', 20], ['-2^2', -4], ['2^3^2', 512], ['1.5m + 2,000', 1502000],
    ['3b÷1k', 3000000], ['200*15%', 30], ['0.1+0.2', 0.3], ['10−4−3', 3], ['2π', 6.28318530718], ['π*10^2', 314.159265359],
  ]) assert.equal(evaluate(text), value, text);
});

test('returns null for anything unfinished or odd', () => {
  for (const text of ['', '2+', '(2', '2)', '1/0', 'alert(1)', '2 3x', '..']) assert.equal(evaluate(text), null, text);
});
