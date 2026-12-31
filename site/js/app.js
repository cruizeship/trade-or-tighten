import { LOCAL_SERVER_URL, SERVER_URL } from './config.js';
import { MAX_POINTS, MISS_FLOOR, MISS_SHARE, pointsFor, round2 } from './engine.js';
import * as fx from './fx.js';
import { clearSession, connectOnline, fetchGames, rememberedSeats, savedSession } from './net.js';
import * as scratchpad from './scratchpad.js';

const root = document.getElementById('app');

// A site running on localhost uses the local backend. ?server= overrides that
// there only, so a shared link to the live site cannot point players elsewhere.
const isLocal = ['localhost', '127.0.0.1'].includes(location.hostname);
const params = new URLSearchParams(location.search);
const serverUrl = isLocal ? params.get('server') || LOCAL_SERVER_URL : SERVER_URL;
// An invite link carries ?room=CODE and opens straight on the Join tab.
const invited = (params.get('room') ?? '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);

let connection = null;
let state = null;
let me = null;
let status = '';
let error = '';
let entering = null; // while waiting to get into a room: 'join', 'rejoin' or a game number
let switching = null; // the next game's number, while the room is changing over
let games = null; // null until the archive has loaded
let moreGames = false;
let gamesError = '';
let mode = invited ? 'join' : 'host'; // which home screen tab is open
let deadline = null; // when the turn timer runs out, on this device's clock
let copied = false; // the invite button shows a check for a moment
let copiedTimer = null;
let savedSettings = null; // the room's settings as the server last sent them
let pendingSettings = null; // changes not sent yet
let settingsTimer = null;
let lastTurnSeconds = 30; // what the timer goes back to when switched on again
let tightening = false; // the Tighten form is open in place of the buttons
let showPayouts = false; // the payout table is open

/** Tiny element builder. Strings become text nodes, so player names are never parsed as HTML. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (value !== false && value != null) el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}

const plain = (n) => round2(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
// Thousands separators everywhere except on years.
const fmt = (n) => (state.question?.unit === 'year' ? String(round2(n)) : plain(n));
// Scores are never years, so they always get thousands separators.
const signed = (n) => `${n > 0 ? '+' : ''}${plain(n).replace('-', '−')}`;
// From 10,000 a score is shortened to K, M, B or T; hovering shows all of it.
const UNITS = [['T', 1e12], ['B', 1e9], ['M', 1e6], ['K', 1e3]];
function scoreCell(n, tone) {
  if (Math.abs(n) < 1e4) return h('b', { class: tone }, signed(n));
  // Judge by the rounded figure, so 999,999 reads as 1M and not 1,000K.
  let i = UNITS.findIndex(([, size]) => Math.abs(n) >= size);
  if (i > 0 && Math.abs(round2(n / UNITS[i][1])) >= 1000) i -= 1;
  const [letter, size] = UNITS[i];
  return h('b', { class: `${tone} short`, title: signed(n), 'aria-label': signed(n) }, `${signed(n / size)}${letter}`);
}
const nameOf = (id) => (id === me ? 'You' : state.players.find((p) => p.id === id)?.name ?? '?');

// ---- connection -----------------------------------------------------------

const handlers = {
  onClock(msLeft) {
    deadline = msLeft == null ? null : Date.now() + msLeft;
    paintClock();
  },
  onState(next, id) {
    // Once you are in, a refresh should rejoin and not reopen the invite.
    if (params.has('room')) {
      params.delete('room');
      history.replaceState(null, '', `${location.pathname}${params.size ? `?${params}` : ''}`);
    }
    if (state?.turnId !== next.turnId || state?.round !== next.round) error = '';
    entering = switching = null;
    // The list may have grown while this game was being played.
    if (next.phase === 'over' && state?.phase !== 'over') loadGames(true);
    // Flash what the clock just cost you. Not on joining, when it is old news.
    const seen = state?.round === next.round ? state.misses?.length ?? 0 : 0;
    if (state) for (const miss of (next.misses ?? []).slice(seen)) if (miss.playerId === id) fx.penalty(miss.loss);
    savedSettings = next.settings;
    state = pendingSettings ? { ...next, settings: { ...next.settings, ...pendingSettings } } : next;
    me = id;
    if (next.result) markPlayed(next.game.number);
    render();
  },
  onError(message) {
    // Undo a setting that was shown before the server turned it down.
    if (state && savedSettings) state = { ...state, settings: savedSettings };
    error = message;
    switching = null;
    render();
  },
  onStatus(message) {
    // Called on every message: redrawing then would swap buttons out mid-click.
    if (message === status) return;
    status = message;
    if (message) switching = null; // the request may have been lost
    render();
  },
  onGone(message) {
    goHome();
    error = message;
    render();
  },
};

function goHome() {
  connection?.close();
  clearTimeout(settingsTimer);
  entering = switching = null;
  connection = state = me = deadline = savedSettings = pendingSettings = null;
  status = error = '';
  copied = false;
  render();
}

// Which games this browser has seen answers for.
const played = () => new Set(JSON.parse(localStorage.getItem('tot-played') || '[]'));

function markPlayed(number) {
  localStorage.setItem('tot-played', JSON.stringify([...played().add(number)]));
}

/** Load the next page of the archive, or with `fresh` start over from the newest. */
async function loadGames(fresh = false) {
  gamesError = '';
  try {
    const page = await fetchGames(serverUrl, fresh ? undefined : games?.at(-1)?.number);
    games = fresh ? page.games : [...(games ?? []), ...page.games];
    moreGames = page.more;
  } catch (e) {
    gamesError = e.name === 'Error' ? e.message : 'Could not reach the server.';
  }
  render();
}

function leave() {
  (connection.leave ?? connection.close)();
  goHome();
}

function playOnline(hello) {
  error = '';
  // The screen stays as it is until the server lets us in.
  entering = hello.type === 'create' ? hello.game : hello.type;
  if (hello.seat) entering = hello.seat.code;
  connection = connectOnline({ url: serverUrl, hello, ...handlers });
  render();
}

function send(message) {
  error = '';
  // The round lets the server reject a move made against an earlier question.
  connection.send({ ...message, round: state.round });
}

// ---- screens --------------------------------------------------------------

const nameField = () => document.getElementById('name')?.value.trim() ?? '';

function online(hello) {
  if (entering !== null) return;
  const name = nameField();
  const problem = !name ? 'Enter your name first.' : hello.type === 'join' && !hello.code ? 'Enter the room code.' : '';
  if (problem) {
    return handlers.onError(problem);
  }
  localStorage.setItem('tot-name', name);
  clearSession();
  // Same room and name as a seat this browser holds: go straight back to it.
  const seat = hello.type === 'join' && seats().find((s) => s.code === hello.code && s.name?.toLowerCase() === name.toLowerCase());
  playOnline(seat ? { type: 'rejoin', seat } : { ...hello, name });
}

const seats = () => rememberedSeats().filter((s) => s.url === serverUrl);

// Only the latest room is offered: seats are remembered newest first.
function rejoinButtons() {
  return seats().slice(0, 1).map((seat) => h('button', {
    type: 'button', class: `pill rejoin${entering === seat.code ? ' busy' : ''}`,
    onclick: () => entering === null && playOnline({ type: 'rejoin', seat }),
  }, `Rejoin ${seat.code}${seat.name ? ` as ${seat.name}` : ''}`));
}

// Someone is asking for a seat by name; whoever may answer sees this.
function claimRequests() {
  return (state?.claims ?? []).map(({ playerId, name }) => h('div', { class: 'banner claim', role: 'alert' },
    h('span', {}, `Someone wants to rejoin as ${name}`),
    h('button', { id: `allow-${playerId}`, class: 'chip solid', onclick: () => send({ type: 'admit', playerId, allow: true }) }, 'Allow'),
    h('button', { id: `deny-${playerId}`, class: 'chip', onclick: () => send({ type: 'admit', playerId, allow: false }) }, 'Deny')));
}

// Number 0 is the server's sample game.
const gameName = (g) => (g.number ? `Game No. ${g.number}` : 'Sample game');

function setMode(next) {
  mode = next;
  error = '';
  render();
}

function homeScreen() {
  const tab = (id, label) => h('button', {
    id: `tab-${id}`, type: 'button', 'aria-pressed': String(mode === id), onclick: () => setMode(id),
  }, label);
  const field = (label, props) => h('label', { class: 'group' },
    h('span', { class: 'label' }, label),
    h('input', { class: 'field', ...props }));
  const name = () => field('Display name', { id: 'name', maxlength: 20, autocomplete: 'nickname', placeholder: 'Your name', value: localStorage.getItem('tot-name') ?? '' });

  let controls;
  if (!serverUrl) controls = h('p', { class: 'note' }, 'The game server is not connected yet.');
  else {
    controls = [
      ...rejoinButtons(),
      h('div', { class: 'tabs', role: 'group', 'aria-label': 'Host or join' }, tab('host', 'Host'), tab('join', 'Join')),
      mode === 'host'
        ? [h('p', { class: 'hint' }, 'Enter your name, then pick a game below.'), name()]
        : h('form', {
          class: 'join',
          onsubmit: (e) => {
            e.preventDefault();
            online({ type: 'join', code: document.getElementById('code').value.trim().toUpperCase() });
          },
        },
          h('p', { class: 'hint' }, 'Enter your name and the code from your host.'),
          name(),
          field('Room code', { id: 'code', placeholder: 'Room code', maxlength: 4, autocomplete: 'off', value: invited }),
          h('button', { class: `pill solid${entering === 'join' ? ' busy' : ''}`, 'aria-busy': String(entering === 'join') }, 'Join game')),
    ].flat();
  }

  return [
    h('section', { class: 'card hero' },
      h('h1', {}, 'Trade or', h('em', {}, 'Tighten')),
      h('p', { class: 'lede' }, 'Make a market on a number.'),
      controls),
    serverUrl && mode === 'host' && archive('Choose a game', 'Host', entering, (game) => online({ type: 'create', game })),
    rules(),
  ];
}

/** The games on offer, each with a button. `pending` is the number being picked. */
function archive(title, verb, pending, pick) {
  const seen = played();
  const date = (d) => (d ? new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '');
  let body;
  if (gamesError) body = h('p', { class: 'empty' }, gamesError, ' ', h('button', { class: 'link', onclick: () => loadGames(!games) }, 'Try again'));
  else if (!games) body = h('p', { class: 'empty' }, 'Loading games…');
  else if (!games.length) body = h('p', { class: 'empty' }, 'No games yet.');
  else {
    body = [
      h('ul', {}, games.map((g) => h('li', {},
        h('div', {},
          h('h3', {}, gameName(g), seen.has(g.number) && h('small', {}, 'played')),
          h('p', {}, g.number ? [g.title, date(g.date)].filter(Boolean).join(', ') : '5 questions')),
        h('button', { class: `chip solid${pending === g.number ? ' busy' : ''}`, 'aria-busy': String(pending === g.number), 'aria-label': `${verb} ${gameName(g)}`, onclick: () => pick(g.number) }, verb)))),
      moreGames && h('button', { class: 'link', onclick: () => loadGames() }, 'Show older games'),
    ];
  }
  return h('section', { class: 'archive' }, h('h2', {}, title), body);
}

function rules() {
  const steps = [
    ['Make a market', 'The opener picks a low and a high for the answer.'],
    ['Tighten or trade', 'Narrow the range and become its maker, buy if the answer is higher, or sell if it is lower. After the first trade, everyone but the maker buys, sells or passes.'],
    ['Settle', 'Above the range, buyers win and sellers lose the distance above it. Below it, sellers win and buyers lose the distance below. Inside, buyers lose the distance to the high end and sellers the distance to the low end. The maker takes the other side.'],
    ['Score', `Every question counts the same: a miss is scored as a percentage of the answer, up to ${MAX_POINTS} points a trade. On year questions, each year is 2 points. A host can turn this off to score the plain distance. Numbers go to two decimals.`],
    ['Turn timer', `If it runs out while you have to open, tighten or trade a market, you lose ${MISS_FLOOR} points. With normalized scores off, it is ${MISS_FLOOR} points or ${MISS_SHARE * 100}% of your score, whichever is more. Once trading has started, running out is a free pass.`],
  ];
  return h('section', { class: 'rules' },
    h('h2', {}, 'How to play'),
    h('ol', {}, steps.map(([title, text]) => h('li', {}, h('h3', {}, title), h('p', {}, text)))));
}

/**
 * What each side of `market` scores at sample answers below, inside and above it,
 * plus one the player types. As maker, the player gets the opposite of a trade.
 */
function payouts(market, asMaker) {
  const { unit } = state.question;
  const { low, high } = market;
  const step = (high - low) / 2 || Math.max(1, Math.abs(high) * 0.1);
  const tidy = (n) => (Number.isInteger(low) && Number.isInteger(high) ? Math.round(n) : Math.round(n * 100) / 100);
  const below = low > 0 && low - step <= 0 ? low / 2 : low - step;
  const samples = [tidy(below), tidy((low + high) / 2), tidy(high + step)];

  const cell = (side, answer) => {
    if (!Number.isFinite(answer)) return h('td', {}, h('span', { class: 'score' }, '—'));
    const points = pointsFor(side, market, answer, unit, state.settings.normalize) * (asMaker ? -1 : 1) || 0;
    return h('td', {}, h('span', { class: `score ${points > 0 ? 'up' : points < 0 ? 'down' : ''}` }, signed(points)));
  };
  const cells = (answer) => [cell('buy', answer), cell('sell', answer)];

  const input = h('input', {
    id: asMaker ? 'whatif-maker' : 'whatif', inputmode: 'decimal', autocomplete: 'off', placeholder: 'Try a number', 'aria-label': 'Try an answer',
    oninput: twoDecimals,
    // Enter must not submit the market form this table may sit in.
    onkeydown: (e) => e.key === 'Enter' && e.preventDefault(),
  });
  const custom = h('tr', { class: 'custom' }, h('th', {}, input));
  const update = () => {
    const text = input.value.replace(/,/g, '').trim();
    // Replace only the score cells: moving the input would drop focus.
    for (const td of custom.querySelectorAll('td')) td.remove();
    custom.append(...cells(text === '' ? NaN : Number(text)));
  };
  update();
  input.addEventListener('input', update);

  return h('div', { class: 'payouts' },
    h('h3', {}, asMaker ? 'Your payouts as maker' : 'Your payouts'),
    h('table', {},
      h('thead', {}, h('tr', {},
        h('th', {}, 'If the answer is'),
        h('th', {}, asMaker ? 'They buy' : 'You buy'),
        h('th', {}, asMaker ? 'They sell' : 'You sell'))),
      h('tbody', {},
        samples.map((answer, i) => h('tr', {},
          h('th', {}, fmt(answer), h('small', {}, ['below', 'inside', 'above'][i])),
          cells(answer))),
        custom)),
    h('p', {}, asMaker ? 'Points are per trader. A pass scores 0.' : 'Passing always scores 0.'));
}

const clockText = () => {
  const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

function paintClock() {
  const clock = document.getElementById('clock');
  if (clock) clock.textContent = deadline == null ? '' : clockText();
}

async function copyLink() {
  const url = new URL(location.pathname, location.href);
  if (isLocal && params.get('server')) url.searchParams.set('server', params.get('server'));
  url.searchParams.set('room', state.code);
  try {
    await navigator.clipboard.writeText(url.href);
  } catch {
    prompt('Copy this invite link', url.href); // no clipboard access
    return;
  }
  copied = true;
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    copied = false;
    if (state) render();
  }, 2000);
  render();
}

// The copy and check icons share one 16px box, so swapping them moves nothing.
function icon(done) {
  const svg = (tag, attributes) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value);
    return el;
  };
  const el = svg('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 2.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
  el.append(...(done
    ? [svg('path', { d: 'M4 12.5l5 5L20 6.5' })]
    : [svg('rect', { x: 9, y: 9, width: 11, height: 11, rx: 2 }), svg('path', { d: 'M5 15V6a2 2 0 0 1 2-2h9' })]));
  return el;
}

function kickButton(player) {
  if (state.hostId !== me || player.id === me) return null;
  return h('button', {
    class: 'kick', type: 'button', 'aria-label': `Remove ${player.name}`, title: `Remove ${player.name}`,
    onclick: () => {
      // Mid-game this cannot be undone, so ask first.
      if (state.phase === 'lobby' || confirm(`Remove ${player.name} from the game?`)) send({ type: 'kick', playerId: player.id });
    },
  }, '✕');
}

// Initials on a colour that stays with the player's seat.
const avatar = (player) => h('span', { class: `avatar a${state.players.indexOf(player) % 8}`, 'aria-hidden': 'true' },
  player.name.slice(0, 2).toUpperCase());

// Games this player has won since joining the room.
const winsBadge = ({ wins }) => wins > 0 && h('span', {
  class: 'wins', title: `${wins} ${wins === 1 ? 'game' : 'games'} won`, 'aria-label': `${wins} ${wins === 1 ? 'game' : 'games'} won`,
}, `★ ${wins}`);

const inviteButton = (label) => h('button', {
  id: 'copy', type: 'button', class: 'chip invite', title: 'Copy invite link',
  'aria-label': copied ? 'Invite link copied' : `Copy invite link for room ${state.code}`, onclick: copyLink,
}, label, icon(copied));

const duration = (seconds) => [
  seconds >= 60 && `${Math.floor(seconds / 60)} min`,
  seconds % 60 && `${seconds % 60} sec`,
].filter(Boolean).join(' ');

// Show a choice at once, and send it when the clicking stops: one message per
// click would trip the server's rate limit.
function changeSettings(change) {
  state = { ...state, settings: { ...state.settings, ...change } };
  pendingSettings = { ...pendingSettings, ...change };
  clearTimeout(settingsTimer);
  settingsTimer = setTimeout(flushSettings, 350);
  render();
}

function flushSettings() {
  clearTimeout(settingsTimer);
  if (!pendingSettings) return;
  const change = pendingSettings;
  pendingSettings = null;
  send({ type: 'settings', ...change });
}

const TURN_STEPS = [10, 15, 20, 30, 45, 60, 90, 120, 180, 300, 600];

const toggle = (id, label, on, onclick) => h('button', {
  id, type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(on), 'aria-label': label, onclick,
});

function settingsPanel() {
  const { turnSeconds, normalize } = state.settings;
  if (state.hostId !== me) {
    return h('p', { class: 'note' },
      `Turn timer: ${turnSeconds ? duration(turnSeconds) : 'off'}. Normalized scores: ${normalize ? 'on' : 'off'}.`);
  }
  if (turnSeconds) lastTurnSeconds = turnSeconds;
  const step = (id, label, next) => h('button', {
    id, type: 'button', class: 'step', 'aria-label': label, disabled: next === undefined,
    onclick: () => changeSettings({ turnSeconds: next }),
  }, id === 'shorter' ? '−' : '+');

  return h('div', { class: 'settings' },
    h('p', { class: 'label' }, 'Game options'),
    h('div', { class: 'option stacked' },
      h('div', { class: 'row' },
        h('span', {}, 'Turn timer', h('small', {}, turnSeconds ? 'Time for each move' : 'No time limit')),
        toggle('timer', 'Turn timer', turnSeconds > 0, () => changeSettings({ turnSeconds: turnSeconds ? 0 : lastTurnSeconds }))),
      turnSeconds > 0 && h('div', { class: 'stepper' },
        step('shorter', 'Less time', TURN_STEPS.findLast((n) => n < turnSeconds)),
        h('output', { 'aria-live': 'polite' }, duration(turnSeconds)),
        step('longer', 'More time', TURN_STEPS.find((n) => n > turnSeconds)))),
    h('div', { class: 'option' },
      h('span', {}, 'Normalize scores', h('small', {}, 'Every question counts the same')),
      toggle('normalize', 'Normalize scores', normalize, () => changeSettings({ normalize: !normalize }))));
}

function lobbyScreen() {
  const host = state.hostId === me;
  const count = state.players.length;
  return h('section', { class: 'card' },
    h('p', { class: 'label' }, `Room lobby · ${gameName(state.game)}`),
    h('h2', {}, host ? 'Invite your friends' : 'Waiting for the host'),
    played().has(state.game.number) && h('p', { class: 'note' }, 'You have played this game before.'),
    h('div', { class: 'codebox' },
      h('div', {}, h('p', { class: 'label' }, 'Room code'), h('p', { class: 'code' }, state.code)),
      inviteButton('Invite link')),
    h('p', { class: 'label' }, `Turn order · ${count} ${count === 1 ? 'player' : 'players'}`),
    h('ul', { class: 'roster' }, state.players.map((p) =>
      h('li', {}, avatar(p), p.name, winsBadge(p), p.id === state.hostId && h('small', {}, 'host'), !p.connected && h('small', {}, 'away'), kickButton(p)))),
    settingsPanel(),
    host && h('button', { class: 'pill solid wide', disabled: count < 2, onclick: () => { flushSettings(); send({ type: 'start' }); } }, 'Start game'),
    host && count < 2 && h('p', { class: 'note' }, 'You need at least 2 players.'));
}

// The game card keeps one height whoever is to move: the market box, the turn
// line and the action area are always there, and only what is enabled changes.

const readNumber = (id) => {
  const text = document.getElementById(id)?.value.replace(/,/g, '').trim() ?? '';
  return text === '' ? NaN : round2(Number(text));
};

// Stops a third decimal from being typed or pasted.
const twoDecimals = (e) => {
  const cut = e.target.value.replace(/^(\s*-?[\d,]*\.\d{2})\d+\s*$/, '$1');
  if (cut !== e.target.value) e.target.value = cut;
};

function quote() {
  const { market } = state;
  const side = (label, value) => {
    const text = value === undefined ? '—' : fmt(value);
    return h('div', {}, h('span', { class: 'label' }, label), h('strong', { class: text.length > 9 ? 'long' : '' }, text));
  };
  return [
    h('div', { class: 'quote' }, side('Low · Sell', market?.low), side('High · Buy', market?.high)),
    h('div', { class: 'makerline' },
      h('span', {}, market ? `Maker: ${nameOf(market.makerId)}` : 'No market yet'),
      market && h('span', {}, `Width: ${plain(market.high - market.low)}`)),
  ];
}

function payoutTable() {
  if (tightening || state.phase === 'opening') {
    const low = readNumber('low');
    const high = readNumber('high');
    if (low <= high) return payouts({ low, high }, true);
  }
  if (state.market) return payouts(state.market, state.market.makerId === me);
  return h('p', { class: 'note' }, 'Enter a low and a high to see payouts.');
}

function marketForm({ label, mine, cancel }) {
  const input = (id, text) => h('label', { class: 'boxed' },
    h('span', { class: 'label' }, text),
    h('input', { id, inputmode: 'decimal', autocomplete: 'off', disabled: !mine, oninput: twoDecimals }));
  const form = h('form', {
    class: 'market',
    onsubmit: (e) => {
      e.preventDefault();
      const low = readNumber('low');
      const high = readNumber('high');
      if (!Number.isFinite(low) || !Number.isFinite(high)) return handlers.onError('Enter two numbers.');
      send({ type: 'set_market', low, high });
    },
  },
    input('low', 'Low'),
    input('high', 'High'),
    h('div', { class: 'submit' },
      h('button', { class: 'act solid', disabled: !mine }, label),
      cancel && h('button', { type: 'button', class: 'act', onclick: cancel }, 'Cancel')));
  form.addEventListener('input', () => document.getElementById('payout-panel')?.replaceChildren(payoutTable()));
  return form;
}

function actions() {
  const { phase, market, turnId } = state;
  const mine = turnId === me;

  if (phase === 'opening') return marketForm({ label: mine ? 'Open market' : `Waiting for ${nameOf(turnId)}`, mine });
  if (tightening && mine) {
    return marketForm({ label: 'Set tighter market', mine, cancel: () => { tightening = false; render(); } });
  }

  const trading = phase === 'trading';
  const open = trading ? market.makerId !== me && !state.yourTrade : mine;
  const button = (id, kind, label, enabled, onclick) => h('button', {
    id, type: 'button', class: `act ${kind}${state.yourTrade === id ? ' chosen' : ''}`, disabled: !enabled, onclick,
  }, label);
  const trade = (side) => () => send({ type: 'trade', side });

  return h('div', { class: 'grid' },
    button('sell', 'dark', `Sell @ ${fmt(market.low)}`, open, trade('sell')),
    button('buy', 'solid', `Buy @ ${fmt(market.high)}`, open, trade('buy')),
    button('tighten', '', trading ? 'Locked' : 'Tighten', !trading && mine && market.high > market.low,
      () => { tightening = true; render(); }),
    button('hold', '', 'Pass', trading && open, trade('hold')));
}

function turnLine() {
  const { phase, market, turnId } = state;
  let text;
  if (phase !== 'trading') text = turnId === me ? 'Your turn' : `${nameOf(turnId)}’s turn`;
  else if (market.makerId === me) text = 'You are the market maker';
  else text = state.yourTrade ? 'Waiting for the others' : 'Your turn';
  return h('div', { class: 'turnline' },
    h('p', {}, text),
    h('button', { id: 'payouts-toggle', type: 'button', class: 'chip', 'aria-pressed': String(showPayouts), onclick: () => { showPayouts = !showPayouts; render(); } }, 'Payouts'));
}

function headline() {
  const { phase, firstTrade } = state;
  if (phase === 'opening') return 'Opening quote';
  if (phase === 'tightening') return 'Market open';
  if (phase === 'reveal') return 'Answer';
  return `Market locked · ${nameOf(firstTrade.playerId)} chose to ${firstTrade.side}`;
}

function gameCard() {
  const { question } = state;
  const reveal = state.phase === 'reveal';
  return h('section', { class: 'card play' },
    h('p', { class: 'label' }, headline()),
    h('div', {},
      h('h2', {}, question.text),
      h('p', { class: 'unit' }, question.unit === 'year' ? 'Year' : question.unit)),
    reveal
      ? [
        h('p', { class: 'answer' }, h('strong', {}, fmt(state.result.answer))),
        quote(),
        state.hostId === me
          ? h('button', { class: 'act solid', onclick: () => send({ type: 'next' }) },
            state.round + 1 < state.totalRounds ? 'Next question' : 'Final standings')
          : h('p', { class: 'note' }, 'Waiting for the host'),
      ]
      : [
        quote(),
        turnLine(),
        h('div', { class: 'actions' }, actions()),
        showPayouts && h('div', { id: 'payout-panel' }, payoutTable()),
      ]);
}

function standings() {
  const deltas = state.result?.deltas;
  const tone = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : '');
  const rows = [...state.players].sort((a, b) => b.score - a.score).map((p) => {
    // This round: the settlement, less anything lost to the clock.
    const lost = (state.misses ?? []).filter((m) => m.playerId === p.id).reduce((sum, m) => sum + m.loss, 0);
    const delta = deltas || lost ? round2((deltas?.[p.id] ?? 0) - lost) : null;
    return h('li', { class: p.id === state.turnId ? 'turn' : '' },
      avatar(p),
      h('span', { class: 'who' }, p.name,
        winsBadge(p),
        p.id === me && h('small', {}, 'you'),
        p.id === state.market?.makerId && h('small', { class: 'mm' }, 'maker'),
        !p.connected && h('small', {}, 'away')),
      delta === null ? h('b', {}, '—') : scoreCell(delta, tone(delta)),
      scoreCell(p.score, tone(p.score)),
      state.hostId === me && state.phase !== 'over' && h('span', { class: 'slot' }, kickButton(p)));
  });
  return h('section', { class: 'panel' },
    h('h2', {}, 'Standings'),
    h('ul', {},
      h('li', { class: 'head' },
        h('span', { class: 'who' }, 'Player'), h('b', {}, 'Round'), h('b', {}, 'Total'),
        state.hostId === me && state.phase !== 'over' && h('span', { class: 'slot' })),
      rows));
}

/** Every move this question. Later trades stay hidden until the answer is shown. */
function orderFlow() {
  const { history, firstTrade, result, market } = state;
  const side = (s) => (s === 'buy' ? `Buy @ ${fmt(market.high)}` : s === 'sell' ? `Sell @ ${fmt(market.low)}` : 'Pass');
  const missed = (after) => (state.misses ?? []).filter((m) => m.after === after)
    .map((m) => [m.playerId, `Out of time ${signed(-m.loss)}`, 'sell']);
  const moves = [...missed(0), ...history.flatMap((m, i) => [
    [m.playerId, `${i ? 'Tighten' : 'Open'} ${fmt(m.low)} – ${fmt(m.high)}`, ''],
    ...missed(i + 1),
  ])];
  if (firstTrade) {
    moves.push([firstTrade.playerId, side(firstTrade.side), firstTrade.side]);
    const others = (result ? Object.keys(result.trades) : state.decided).filter((id) => id !== firstTrade.playerId);
    for (const id of others) moves.push([id, result ? side(result.trades[id]) : 'Decided', result?.trades[id] ?? '']);
  }
  return h('section', { class: 'panel' },
    h('h2', {}, 'Order flow'),
    moves.length
      ? h('ol', {}, moves.map(([id, text, kind], i) => h('li', {},
        h('small', {}, String(i + 1).padStart(2, '0')),
        h('span', { class: 'who' }, nameOf(id)),
        h('b', { class: kind }, text))))
      : h('p', { class: 'empty' }, 'No moves yet.'));
}

function pickNextGame(game) {
  if (switching !== null) return;
  switching = game;
  send({ type: 'new_game', game });
  render();
}

function gameScreen() {
  if (state.phase === 'over') {
    const host = state.hostId === me;
    return [
      h('section', { class: 'card' },
        h('h2', {}, 'Final standings'),
        h('p', { class: 'note' }, host
          ? `Pick another game below. Room ${state.code} stays open.`
          : 'Stay here: the host can pick another game.'),
        h('button', { class: 'act', onclick: leave }, 'Leave room')),
      standings(),
      host && archive('Play another game', 'Play', switching, pickNextGame),
    ];
  }
  return [gameCard(), standings(), orderFlow()];
}

// ---- render ---------------------------------------------------------------

function render() {
  // A re-render must not wipe what the player is typing.
  const typed = new Map([...root.querySelectorAll('input[id]:not([data-synced])')].map((el) => [el.id, el.value]));
  const focused = document.activeElement?.id;
  const turnKey = state ? `${state.round}:${state.history.length}:${state.phase}` : 'home';
  const keep = root.dataset.turn === turnKey;
  root.dataset.turn = turnKey;
  if (!keep) tightening = false;

  const screen = [!state ? homeScreen() : state.phase === 'lobby' ? lobbyScreen() : gameScreen()].flat().filter(Boolean);
  // Messages go under the blue box. "Connecting" is shown by the button instead.
  const showStatus = status && (state || status !== 'Connecting…');
  screen.splice(1, 0, ...[
    ...claimRequests(),
    showStatus && h('p', { class: 'banner', role: 'status' }, status,
      !state && h('button', { class: 'link', onclick: leave }, 'Cancel')),
    error && h('p', { class: 'banner error', role: 'alert' }, error),
  ].filter(Boolean));

  const playing = state && state.phase !== 'lobby';
  if (playing && state.phase !== 'over') scratchpad.setQuestion(`tot-notes-${state.code}-${state.game.number}-${state.round}`, state.round + 1);
  else scratchpad.close();
  root.replaceChildren(...[
    state && h('nav', {},
      h('button', { class: 'back', 'aria-label': 'Leave game', title: 'Leave game', onclick: leave }, '‹'),
      h('span', { class: 'brand' }, 'Trade or Tighten'),
      playing && inviteButton(state.code)),
    playing && state.phase !== 'over' && h('div', { class: 'meta' },
      h('p', {}, `${gameName(state.game)} · Question ${state.round + 1} of ${state.totalRounds}`),
      h('div', {},
        deadline != null && h('span', { id: 'clock', role: 'timer' }, clockText()),
        h('button', { id: 'pad-toggle', type: 'button', class: 'chip', onclick: scratchpad.toggle }, 'Scratchpad'))),
    ...screen,
  ].filter(Boolean));
  fx.shake(root.querySelector('.card.play'));
  root.querySelector('.banner.error')?.scrollIntoView({ block: 'nearest' });

  if (keep) {
    for (const [id, value] of typed) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.value = value;
      if (value) el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (focused) document.getElementById(focused)?.focus();
  }
}

render();
setInterval(paintClock, 250);
if (serverUrl) loadGames(true);

// Refreshing the page puts you back in your online game.
const session = savedSession();
if (session && session.url === serverUrl && (!invited || session.code === invited)) playOnline({ type: 'rejoin' });
