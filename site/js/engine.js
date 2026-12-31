// Game rules as pure functions, with no DOM or network code.
// Reusable as is by a JavaScript server.

export const MAX_PLAYERS = 8;
export const SIDES = ['buy', 'sell', 'hold'];
const LIMIT = 1e15;
const MIN_TURN_SECONDS = 5;
const MAX_TURN_SECONDS = 3600;

export const QUESTIONS_PER_GAME = 5;
export const MAX_POINTS = 100; // per trade, per round
// Missing a turn costs MISS_FLOOR points. With raw scores, which have no fixed
// size, it costs MISS_SHARE of your score when that is more.
export const MISS_FLOOR = 10;
export const MISS_SHARE = 0.1;

/** Every number in the game is kept to the hundredth; halves round away from zero. */
export function round2(n) {
  return (Math.sign(n) * Math.round(Math.abs(n) * 100 * (1 + Number.EPSILON))) / 100 || 0;
}

/**
 * One trader's points. The miss is rescaled so that questions in the millions and
 * in single digits weigh the same: it counts as a percentage of the answer. Year
 * questions use 2 points per year, since a percentage of 1989 would be tiny.
 * With `normalize` off, points are the plain distance, uncapped.
 */
export function pointsFor(side, { low, high }, answer, unit, normalize = true) {
  if (side === 'hold') return 0;
  const buy = side === 'buy';
  [low, high, answer] = [low, high, answer].map(round2);
  let distance;
  if (answer > high) distance = buy ? answer - high : high - answer;
  else if (answer < low) distance = buy ? answer - low : low - answer;
  else distance = buy ? answer - high : low - answer;
  if (!normalize) return round2(distance);
  const scale = unit === 'year' ? 50 : Math.abs(answer) || 1;
  return Math.max(-MAX_POINTS, Math.min(MAX_POINTS, round2((100 * distance) / scale))) || 0;
}

/** Points for each trader and for the market maker. `trades` maps playerId -> side. */
export function settle(market, answer, trades, unit, normalize = true) {
  const deltas = { [market.makerId]: 0 };
  let traderTotal = 0;
  for (const [id, side] of Object.entries(trades)) {
    deltas[id] = pointsFor(side, market, answer, unit, normalize);
    traderTotal += deltas[id];
  }
  deltas[market.makerId] = -round2(traderTotal) || 0;
  return deltas;
}

/** `game` is {number, title, questions: [{id, text, unit, answer}]}, played in order. */
export function createRoom(code, game) {
  return {
    code, game: { number: game.number, title: game.title }, questions: game.questions,
    hostId: null, creatorId: null, players: [], phase: 'lobby', round: 0,
    openerIndex: 0, turnId: null, market: null, history: [],
    firstTrade: null, trades: {}, result: null, misses: [],
    settings: { turnSeconds: 0, normalize: true }, passes: 0, turnEndsAt: null, timerKey: null,
  };
}

function fail(message) {
  throw new Error(message);
}

export function addPlayer(room, id, name) {
  if (room.phase !== 'lobby') fail('The game has already started.');
  if (room.players.length >= MAX_PLAYERS) fail('This room is full.');
  const clean = String(name ?? '').trim().slice(0, 20);
  if (!clean) fail('Enter a name.');
  if (room.players.some((p) => p.name.toLowerCase() === clean.toLowerCase())) fail('That name is taken.');
  room.players.push({ id, name: clean, score: 0, wins: 0, connected: true });
  room.hostId ??= id;
  room.creatorId ??= id;
}

export function removePlayer(room, id) {
  const player = room.players.find((p) => p.id === id);
  if (!player) return;
  // The creator keeps their seat even in the lobby, so they can come back to it.
  if (room.phase !== 'lobby' || id === room.creatorId) {
    player.connected = false; // keep the seat so they can rejoin
    return;
  }
  room.players = room.players.filter((p) => p !== player);
  if (room.hostId === id) room.hostId = room.players[0]?.id ?? null;
}

function startRound(room) {
  room.phase = 'opening';
  room.turnId = room.players[room.openerIndex].id;
  room.market = null;
  room.history = [];
  room.firstTrade = null;
  room.trades = {};
  room.result = null;
  room.misses = [];
  room.passes = 0;
}

function nextSeat(room, fromId) {
  const i = room.players.findIndex((p) => p.id === fromId);
  return room.players[(i + 1) % room.players.length].id;
}

function setMarket(room, id, low, high) {
  if (room.phase !== 'opening' && room.phase !== 'tightening') fail('The market cannot change now.');
  if (room.turnId !== id) fail('It is not your turn.');
  if (![low, high].every((n) => Number.isFinite(n) && Math.abs(n) <= LIMIT)) fail('Enter two numbers.');
  [low, high] = [low, high].map(round2);
  if (low > high) fail('The low end must not be above the high end.');
  const current = room.market;
  if (current) {
    if (low < current.low || high > current.high) fail('Stay inside the current market.');
    if (high - low >= current.high - current.low) fail('The new market must be narrower.');
  }
  room.market = { low, high, makerId: id };
  room.history.push({ playerId: id, low, high });
  room.passes = 0;
  room.phase = 'tightening';
  room.turnId = nextSeat(room, id);
}

function reveal(room) {
  const { unit } = room.questions[room.round];
  const answer = round2(room.questions[room.round].answer);
  const deltas = settle(room.market, answer, room.trades, unit, room.settings?.normalize ?? true);
  for (const p of room.players) p.score = round2(p.score + (deltas[p.id] ?? 0));
  room.result = { answer, trades: { ...room.trades }, deltas };
  room.phase = 'reveal';
  room.turnId = null;
}

function trade(room, id, side) {
  if (!SIDES.includes(side)) fail('Choose buy, sell or pass.');
  if (room.phase === 'tightening') {
    // The first buy or sell closes the market.
    if (room.turnId !== id) fail('It is not your turn.');
    if (side === 'hold') fail('Tighten, buy or sell.');
    room.firstTrade = { playerId: id, side };
    room.phase = 'trading';
    room.turnId = null;
  } else if (room.phase !== 'trading') {
    fail('Trading is not open.');
  }
  if (id === room.market.makerId) fail('The market maker does not trade.');
  if (id in room.trades) fail('You have already decided.');
  room.trades[id] = side;
  if (Object.keys(room.trades).length === room.players.length - 1) reveal(room);
}

function changeSettings(room, id, { turnSeconds, normalize }) {
  if (room.phase !== 'lobby') fail('Settings are locked once the game starts.');
  if (id !== room.hostId) fail('Only the host can change settings.');
  const next = { turnSeconds: 0, normalize: true, ...room.settings };
  if (turnSeconds !== undefined) {
    const valid = Number.isInteger(turnSeconds)
      && (turnSeconds === 0 || (turnSeconds >= MIN_TURN_SECONDS && turnSeconds <= MAX_TURN_SECONDS));
    if (!valid) fail('The turn timer must be 5 seconds to 60 minutes.');
    next.turnSeconds = turnSeconds;
  }
  if (normalize !== undefined) next.normalize = Boolean(normalize);
  room.settings = next;
}

// Who plays after `fromId`, never handing the turn to the market maker.
function nextTrader(room, fromId) {
  let next = nextSeat(room, fromId);
  if (next === room.market?.makerId) next = nextSeat(room, next);
  return next;
}

/** The host removes someone for good, in the lobby or mid-game. */
function kick(room, id, targetId) {
  if (id !== room.hostId) fail('Only the host can remove players.');
  if (targetId === id) fail('You cannot remove yourself.');
  const index = room.players.findIndex((p) => p.id === targetId);
  if (index < 0) fail('That player is not in the room.');
  const following = room.players.length > 1 ? nextSeat(room, targetId) : null;
  room.players.splice(index, 1);
  if (room.phase === 'lobby') return;

  if (index < room.openerIndex) room.openerIndex -= 1;
  room.openerIndex %= room.players.length;
  if (room.phase === 'reveal' || room.phase === 'over') return;
  if (room.players.length < 2) {
    room.phase = 'over';
    room.turnId = null;
    return;
  }
  // A market or first trade cannot outlive its owner: replay the question.
  if (room.market?.makerId === targetId || room.firstTrade?.playerId === targetId) return startRound(room);
  room.history = room.history.filter((m) => m.playerId !== targetId);
  delete room.trades[targetId];
  if (room.phase === 'trading') {
    if (Object.keys(room.trades).length === room.players.length - 1) reveal(room);
  } else if (room.turnId === targetId) {
    room.turnId = following === room.market?.makerId ? nextSeat(room, following) : following;
  }
}

/** Letting the clock run out on a market costs points. */
function penalize(room) {
  const player = room.players.find((p) => p.id === room.turnId);
  const normalize = room.settings?.normalize ?? true;
  const loss = normalize ? MISS_FLOOR : Math.max(MISS_FLOOR, round2(player.score * MISS_SHARE));
  player.score = round2(player.score - loss);
  (room.misses ??= []).push({ playerId: player.id, loss, after: room.history.length });
}

/** What happens when the turn timer runs out. A missed trade is a free pass. */
function timeUp(room) {
  if (room.phase === 'trading') {
    for (const p of room.players) {
      if (room.phase === 'trading' && p.id !== room.market.makerId && !(p.id in room.trades)) trade(room, p.id, 'hold');
    }
    return;
  }
  penalize(room);
  if (room.phase === 'tightening') {
    // Once everyone has let the clock run out, the round ends with no trades.
    room.passes = (room.passes ?? 0) + 1;
    if (room.passes >= room.players.length - 1) return reveal(room);
  }
  room.turnId = nextTrader(room, room.turnId);
}

/**
 * After a game ends, the host loads another into the same room. Everyone goes
 * back to the lobby with a clean score. `gone` is a Set of player ids who left.
 */
export function newGame(room, id, game, gone = new Set()) {
  if (room.phase !== 'over') fail('Finish this game first.');
  if (id !== room.hostId) fail('Only the host can pick the next game.');
  const players = room.players.filter((p) => p.id === id || p.id === room.creatorId || !gone.has(p.id));
  const { code, hostId, creatorId, settings } = room;
  Object.assign(room, createRoom(code, game), {
    hostId, creatorId, settings, players: players.map((p) => ({ ...p, score: 0 })),
  });
}

/** Start a fresh deadline whenever someone new is on the clock. `now` is in ms. */
export function syncTimer(room, now) {
  const seconds = room.settings?.turnSeconds ?? 0;
  const running = seconds > 0 && ['opening', 'tightening', 'trading'].includes(room.phase);
  const key = running ? [room.round, room.phase, room.turnId, room.history.length, room.passes].join(':') : null;
  if (key === (room.timerKey ?? null)) return;
  room.timerKey = key;
  room.turnEndsAt = running ? now + seconds * 1000 : null;
}

/** Make the timed-out move if the deadline has passed. */
export function tick(room, now) {
  syncTimer(room, now);
  if (room.turnEndsAt == null || now < room.turnEndsAt) return;
  timeUp(room);
  syncTimer(room, now);
}

/** Apply one client message. Throws an Error with a player-facing message if it is illegal. */
export function apply(room, id, message) {
  if (!room.players.some((p) => p.id === id)) fail('You are not in this room.');
  switch (message.type) {
    case 'settings':
      changeSettings(room, id, message);
      break;
    case 'kick':
      kick(room, id, message.playerId);
      break;
    case 'start':
      if (room.phase !== 'lobby') fail('The game has already started.');
      if (id !== room.hostId) fail('Only the host can start.');
      if (room.players.length < 2) fail('You need at least 2 players.');
      startRound(room);
      break;
    case 'set_market':
      setMarket(room, id, message.low, message.high);
      break;
    case 'trade':
      trade(room, id, message.side);
      break;
    case 'next':
      if (room.phase !== 'reveal') fail('The round is not over.');
      if (id !== room.hostId) fail('Only the host can continue.');
      if (room.round + 1 >= room.questions.length) {
        finish(room);
      } else {
        room.round += 1;
        room.openerIndex = (room.openerIndex + 1) % room.players.length;
        startRound(room);
      }
      break;
    default:
      fail('Unknown action.');
  }
}

/** Ends the game and counts a win for the top score. A tie of everyone is no win. */
function finish(room) {
  room.phase = 'over';
  const best = Math.max(...room.players.map((p) => p.score));
  const winners = room.players.filter((p) => p.score === best);
  if (winners.length === room.players.length) return;
  for (const p of winners) p.wins = (p.wins ?? 0) + 1;
}

/** The snapshot one player may see: no answer or hidden trades before the reveal. */
export function viewFor(room, id) {
  const q = room.phase === 'lobby' ? null : room.questions[room.round];
  return structuredClone({
    code: room.code,
    game: room.game,
    hostId: room.hostId,
    creatorId: room.creatorId,
    phase: room.phase,
    round: room.round,
    totalRounds: room.questions.length,
    settings: { turnSeconds: 0, normalize: true, ...room.settings },
    players: room.players,
    question: q && { id: q.id, text: q.text, unit: q.unit },
    turnId: room.turnId,
    market: room.market,
    history: room.history,
    firstTrade: room.firstTrade,
    decided: Object.keys(room.trades),
    yourTrade: room.trades[id] ?? null,
    result: room.result,
    misses: room.misses ?? [],
  });
}

/**
 * Keep a game moving when players have gone quiet. `away` is a Set of player ids.
 * Returns true if the room changed.
 */
export function skipAway(room, away) {
  let changed = false;
  const present = (p) => !away.has(p.id);
  // Someone stands in as host while the creator is gone, and hands it back.
  const creator = room.players.find((p) => p.id === room.creatorId && present(p));
  if (creator && room.hostId !== creator.id) {
    room.hostId = creator.id;
    changed = true;
  } else if (away.has(room.hostId)) {
    const host = room.players.find(present);
    if (host) {
      room.hostId = host.id;
      changed = true;
    }
  }
  if (room.phase === 'trading') {
    for (const p of room.players) {
      if (room.phase === 'trading' && away.has(p.id) && p.id !== room.market.makerId && !(p.id in room.trades)) {
        trade(room, p.id, 'hold');
        changed = true;
      }
    }
  } else if ((room.phase === 'opening' || room.phase === 'tightening') && away.has(room.turnId)) {
    let next = room.turnId;
    for (let i = 1; i < room.players.length; i += 1) {
      next = nextSeat(room, next);
      if (!away.has(next) && next !== room.market?.makerId) {
        room.turnId = next;
        return true;
      }
    }
  }
  return changed;
}
