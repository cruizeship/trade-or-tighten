import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addPlayer, apply, createRoom, newGame, pointsFor, removePlayer, round2, settle, skipAway, tick, viewFor } from '../site/js/engine.js';

// Small, large, decimal, negative and year answers.
const QUESTIONS = [
  { id: 'a', text: '?', unit: 'x', answer: 3 },
  { id: 'b', text: '?', unit: 'x', answer: 10080 },
  { id: 'c', text: '?', unit: 'x', answer: 42.195 },
  { id: 'd', text: '?', unit: 'year', answer: 1989 },
  { id: 'e', text: '?', unit: 'x', answer: -40 },
];

const market = { low: 50, high: 100, makerId: 'm' };

function game(count = 3) {
  const room = createRoom('T', { number: 1, questions: [{ id: 'q', text: '?', unit: 'x', answer: 120 }, { id: 'r', text: '?', unit: 'x', answer: 5 }] });
  for (let i = 0; i < count; i += 1) addPlayer(room, `p${i}`, `n${i}`);
  apply(room, 'p0', { type: 'start' });
  return room;
}
const open = (room, id, low, high) => apply(room, id, { type: 'set_market', low, high });
const trade = (room, id, side) => apply(room, id, { type: 'trade', side });

test('settlement matches the rules table', () => {
  for (const [answer, buy, sell, maker] of [
    [120, 16.67, -16.67, 0], [101, 0.99, -0.99, 0], [100, 0, -50, 50],
    [70, -42.86, -28.57, 71.43], [50, -100, 0, 100], [30, -66.67, 66.67, 0],
  ]) {
    assert.deepEqual(settle(market, answer, { b: 'buy', s: 'sell', h: 'hold' }, 'x'),
      { m: maker, b: buy, s: sell, h: 0 }, `answer ${answer}`);
  }
});

test('points do not depend on magnitude, are capped, and years use 2 per year', () => {
  const small = pointsFor('buy', { low: 1, high: 8 }, 10, 'x');
  assert.equal(pointsFor('buy', { low: 1e6, high: 8e6 }, 1e7, 'x'), small);
  assert.equal(pointsFor('sell', { low: 500, high: 900 }, 10, 'x'), 100);
  assert.equal(pointsFor('buy', { low: 500, high: 900 }, 10, 'x'), -100);
  assert.equal(pointsFor('buy', { low: 1980, high: 1985 }, 1989, 'year'), 8);
  assert.equal(pointsFor('buy', { low: -5, high: 5 }, 0, 'x'), -100);
});

test('tightening moves the maker role and must narrow', () => {
  const room = game();
  open(room, 'p0', 50, 100);
  assert.throws(() => open(room, 'p1', 50, 100), /narrower/);
  assert.throws(() => open(room, 'p1', 40, 60), /inside/);
  assert.throws(() => open(room, 'p2', 60, 70), /turn/);
  open(room, 'p1', 60, 90);
  assert.equal(room.market.makerId, 'p1');
  assert.equal(room.turnId, 'p2');
});

test('first trade closes the market; reveal once all have decided', () => {
  const room = game();
  open(room, 'p0', 50, 100);
  assert.throws(() => trade(room, 'p1', 'hold'));
  trade(room, 'p1', 'buy');
  assert.equal(room.phase, 'trading');
  assert.throws(() => open(room, 'p2', 60, 70));
  assert.throws(() => trade(room, 'p0', 'sell'), /maker/);
  assert.throws(() => trade(room, 'p1', 'sell'), /already/);
  assert.equal(viewFor(room, 'p2').result, null);
  assert.ok(!('answer' in viewFor(room, 'p2').question));
  trade(room, 'p2', 'hold');
  assert.equal(room.phase, 'reveal');
  assert.deepEqual(room.players.map((p) => p.score), [-16.67, 16.67, 0]);
});

test('the opener rotates and the game ends', () => {
  const room = game(2);
  open(room, 'p0', 1, 2);
  trade(room, 'p1', 'buy');
  apply(room, 'p0', { type: 'next' });
  assert.equal(room.turnId, 'p1');
  open(room, 'p1', 1, 2);
  trade(room, 'p0', 'sell');
  apply(room, 'p0', { type: 'next' });
  assert.equal(room.phase, 'over');
});

test('away players are skipped', () => {
  const room = game();
  open(room, 'p0', 50, 100);
  assert.ok(skipAway(room, new Set(['p1'])));
  assert.equal(room.turnId, 'p2');
  trade(room, 'p2', 'buy');
  assert.ok(skipAway(room, new Set(['p0', 'p1'])));
  assert.equal(room.hostId, 'p2');
  assert.equal(room.phase, 'reveal');
});

test('leaving the lobby frees the seat, except the creator’s', () => {
  const room = createRoom('T', { number: 1, questions: [] });
  addPlayer(room, 'a', 'A');
  addPlayer(room, 'b', 'B');
  addPlayer(room, 'c', 'C');
  removePlayer(room, 'c');
  assert.deepEqual(room.players.map((p) => p.id), ['a', 'b']);

  removePlayer(room, 'a');
  assert.equal(room.players.length, 2);
  skipAway(room, new Set(['a']));
  assert.equal(room.hostId, 'b');
  skipAway(room, new Set());
  assert.equal(room.hostId, 'a');
});

// A legal move at random: open wide, sometimes tighten, otherwise take a side.
function randomMove(room, id) {
  const { phase, market } = room;
  const answer = room.questions[room.round].answer;
  if (phase === 'opening') return { type: 'set_market', low: answer - 10 - Math.random() * 10, high: answer + Math.random() * 10 };
  const width = market.high - market.low;
  if (phase === 'tightening' && width > 1 && Math.random() < 0.4) {
    return { type: 'set_market', low: market.low + width * 0.25, high: market.high - width * 0.25 };
  }
  const sides = phase === 'tightening' ? ['buy', 'sell'] : ['buy', 'sell', 'hold'];
  return { type: 'trade', side: sides[Math.floor(Math.random() * sides.length)] };
}

test('every round finishes and scores sum to zero', () => {
  for (let run = 0; run < 2000; run += 1) {
    const room = createRoom('T', { number: 1, questions: [QUESTIONS[run % QUESTIONS.length]] });
    const count = 2 + (run % 7);
    for (let i = 0; i < count; i += 1) addPlayer(room, `p${i}`, `n${i}`);
    apply(room, 'p0', { type: 'start' });
    let moves = 0;
    while (room.phase !== 'reveal') {
      const id = room.phase === 'trading'
        ? room.players.find((p) => p.id !== room.market.makerId && !(p.id in room.trades)).id
        : room.turnId;
      apply(room, id, randomMove(room, id));
      assert.ok((moves += 1) < 200, 'round did not finish');
    }
    const total = Object.values(room.result.deltas).reduce((a, b) => a + b, 0);
    assert.equal(round2(total), 0, 'scores are zero-sum');
  }
});

test('settings are host only, and normalization can be turned off', () => {
  const room = createRoom('T', { number: 1, questions: [{ id: 'q', text: '?', unit: 'x', answer: 5000 }] });
  addPlayer(room, 'a', 'A');
  addPlayer(room, 'b', 'B');
  assert.throws(() => apply(room, 'b', { type: 'settings', normalize: false }), /host/);
  assert.throws(() => apply(room, 'a', { type: 'settings', turnSeconds: 1 }), /timer/);
  apply(room, 'a', { type: 'settings', normalize: false });
  apply(room, 'a', { type: 'start' });
  open(room, 'a', 100, 200);
  trade(room, 'b', 'buy');
  assert.deepEqual(room.players.map((p) => p.score), [-4800, 4800]);
});

test('the turn timer passes turns, holds for late traders and ends a stalled round', () => {
  const room = createRoom('T', { number: 1, questions: [{ id: 'q', text: '?', unit: 'x', answer: 120 }] });
  for (const id of ['p0', 'p1', 'p2']) addPlayer(room, id, id);
  apply(room, 'p0', { type: 'settings', turnSeconds: 10 });
  apply(room, 'p0', { type: 'start' });
  tick(room, 0);
  tick(room, 9999);
  assert.equal(room.turnId, 'p0');
  tick(room, 10000);
  assert.equal(room.turnId, 'p1');
  open(room, 'p1', 50, 100);
  tick(room, 11000);
  tick(room, 21000);
  assert.equal(room.turnId, 'p0');
  tick(room, 31000);
  assert.equal(room.phase, 'reveal');
  assert.deepEqual(room.players.map((p) => p.score), [-20, 0, -10]); // three missed turns
  assert.equal(room.turnEndsAt, null);
});

test('kicking keeps the game moving', () => {
  const room = game(4);
  open(room, 'p0', 50, 100);
  apply(room, 'p0', { type: 'kick', playerId: 'p1' });
  assert.equal(room.turnId, 'p2');
  trade(room, 'p2', 'buy');
  apply(room, 'p0', { type: 'kick', playerId: 'p3' });
  assert.equal(room.phase, 'reveal');

  const replay = game(3);
  open(replay, 'p0', 50, 100);
  open(replay, 'p1', 60, 90);
  apply(replay, 'p0', { type: 'kick', playerId: 'p1' });
  assert.equal(replay.phase, 'opening');
  assert.equal(replay.market, null);
  apply(replay, 'p0', { type: 'kick', playerId: 'p2' });
  assert.equal(replay.phase, 'over');
});

test('the host can load another game once one is over', () => {
  const room = game(3);
  const next = { number: 2, title: 'Two', questions: [{ id: 's', text: '?', unit: 'x', answer: 7 }] };
  assert.throws(() => newGame(room, 'p0', next), /Finish this game/);
  room.settings = { turnSeconds: 30, normalize: false };
  room.players[1].score = 12;
  room.phase = 'over';
  assert.throws(() => newGame(room, 'p1', next), /Only the host/);

  newGame(room, 'p0', next, new Set(['p2']));
  assert.equal(room.phase, 'lobby');
  assert.equal(room.game.number, 2);
  assert.deepEqual(room.settings, { turnSeconds: 30, normalize: false });
  assert.deepEqual(room.players.map((p) => [p.id, p.score]), [['p0', 0], ['p1', 0]]);
  apply(room, 'p0', { type: 'start' });
  assert.equal(viewFor(room, 'p0').question.id, 's');
});

test('the top score wins the game, and wins carry into the next one', () => {
  const game = { number: 1, questions: [{ id: 'q', text: 'Q', unit: 'things', answer: 100 }] };
  const room = createRoom('T', game);
  addPlayer(room, 'a', 'A');
  addPlayer(room, 'b', 'B');
  const play = (low, high) => {
    apply(room, 'a', { type: 'start', round: 0 });
    apply(room, 'a', { type: 'set_market', round: 0, low, high });
    apply(room, 'b', { type: 'trade', round: 0, side: 'buy' });
    apply(room, 'a', { type: 'next', round: 0 });
  };
  play(10, 20); // B buys far below the answer, so B wins
  assert.deepEqual(room.players.map((p) => p.wins), [0, 1]);
  newGame(room, 'a', game);
  assert.deepEqual(room.players.map((p) => [p.score, p.wins]), [[0, 0], [0, 1]]);
  play(90, 100); // buying at the answer scores 0 for both, so nobody wins
  assert.deepEqual(room.players.map((p) => p.wins), [0, 1]);
});

test('missing a market turn costs 10 points, missing a trade does not, missing a trade does not', () => {
  const room = game(3);
  apply(room, 'p0', { type: 'kick', playerId: 'p2' });
  addScore(room, { p0: 333.33, p1: -50 });
  room.settings.turnSeconds = 10;
  tick(room, 0);
  tick(room, 10000); // p0 misses the opening
  assert.equal(room.players[0].score, 323.33); // flat, however high the score
  open(room, 'p1', 50, 100);
  tick(room, 11000);
  tick(room, 21000); // p0 neither tightens nor trades, which ends the round
  assert.equal(room.phase, 'reveal');
  assert.equal(room.players[0].score, 313.33);
  assert.deepEqual(viewFor(room, 'p0').misses, [{ playerId: 'p0', loss: 10, after: 0 }, { playerId: 'p0', loss: 10, after: 1 }]);

  apply(room, 'p0', { type: 'next' });
  assert.deepEqual(room.misses, []);
  tick(room, 30000);
  tick(room, 40000); // p1 is below zero and still loses points
  assert.equal(room.players[1].score, -60);

  open(room, 'p0', 1, 2);
  trade(room, 'p1', 'buy');
  assert.equal(room.phase, 'reveal');

  const fresh = game(2);
  fresh.settings.turnSeconds = 10;
  tick(fresh, 0);
  tick(fresh, 10000);
  assert.equal(fresh.players[0].score, -10); // nothing to take a share of

  const late = game(3);
  addScore(late, { p2: 40 });
  late.settings.turnSeconds = 10;
  open(late, 'p0', 50, 100);
  trade(late, 'p1', 'buy');
  tick(late, 0);
  tick(late, 10000); // p2 is passed for free
  assert.equal(late.result.trades.p2, 'hold');
  assert.equal(late.players[2].score, 40);
});

const addScore = (room, scores) => room.players.forEach((p) => { p.score = scores[p.id] ?? p.score; });

test('numbers are kept to two decimals', () => {
  assert.equal(round2(1.005), 1.01);
  assert.equal(round2(-1.005), -1.01);
  const room = game();
  open(room, 'p0', 1.23456, 9.999);
  assert.deepEqual([room.market.low, room.market.high], [1.23, 10]);
  assert.throws(() => open(room, 'p1', 1.2349, 9.9999), /narrower/);
});

test('with raw scores, a missed turn costs 10 points or 10%, whichever is more', () => {
  for (const [score, after] of [[-500, -510], [0, -10], [50, 40], [333.33, 300]]) {
    const room = game(2);
    addScore(room, { p0: score });
    Object.assign(room.settings, { turnSeconds: 10, normalize: false });
    tick(room, 0);
    tick(room, 10000);
    assert.equal(room.players[0].score, after, `from ${score}`);
  }
});
