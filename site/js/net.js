// Online connection: REST to find and enter a room, then a WebSocket for play.
// The API is documented in docs/backend.md.

const KEY = 'tot-session';
const SILENCE_MS = 45000; // the server pings every 20 s

export const savedSession = () => JSON.parse(sessionStorage.getItem(KEY) || 'null');
export const clearSession = () => sessionStorage.removeItem(KEY);

// Seats are also remembered beyond the tab, so closing it or leaving by mistake
// can be undone. Rooms are deleted after a day.
const SEATS = 'tot-seats';
const DAY_MS = 86400000;

export const rememberedSeats = () => JSON.parse(localStorage.getItem(SEATS) || '[]')
  .filter((s) => Date.now() - s.savedAt < DAY_MS);

const sameSeat = (a, b) => a.url === b.url && a.code === b.code && a.playerId === b.playerId;

function remember(seat) {
  const others = rememberedSeats().filter((s) => !sameSeat(s, seat));
  localStorage.setItem(SEATS, JSON.stringify([{ ...seat, savedAt: Date.now() }, ...others].slice(0, 8)));
}

export function forgetSeat(seat) {
  localStorage.setItem(SEATS, JSON.stringify(rememberedSeats().filter((s) => !sameSeat(s, seat))));
}

const apiBase = (url) => `${url.replace(/\/+$/, '')}/api/market`;

async function get(url, path) {
  const response = await fetch(apiBase(url) + path, { signal: AbortSignal.timeout(10000) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || `Server error (${response.status}).`);
  return data;
}

/** The archive, newest first. `before` is a game number, for older pages. */
export async function fetchGames(url, before) {
  const { games, more } = await get(url, before ? `/games?before=${before}` : '/games');
  if (!Array.isArray(games)) throw new Error('The server sent no games.');
  return { games, more: Boolean(more) };
}

export function connectOnline({ url, hello, onState, onError, onStatus, onGone, onClock }) {
  const base = apiBase(url);
  let session = null;
  let socket = null;
  let closed = false;
  let retry = null;
  let watchdog = null;
  let shown = '';
  let version = -1;
  let failures = 0;
  let phase = null;
  let creatorId = null;

  function show(state) {
    // Never go back to an older version.
    if (closed || state.version < version) return;
    version = state.version;
    // The time left differs on every message, so it is reported separately.
    const { msLeft, ...rest } = state;
    onClock(msLeft ?? null);
    const next = JSON.stringify(rest);
    if (next === shown) return;
    shown = next;
    phase = state.phase;
    creatorId = state.creatorId;
    remember({ ...session, name: state.players.find((p) => p.id === session.playerId)?.name });
    onState(state, session.playerId);
  }

  function gone(message) {
    if (session) forgetSeat(session);
    close();
    clearSession();
    onGone(message);
  }

  function reconnect() {
    clearTimeout(watchdog);
    socket = null;
    if (closed) return;
    onStatus('Reconnecting…');
    retry = setTimeout(open, Math.min(500 * 2 ** failures, 15000));
    failures += 1;
  }

  // A dropped network does not always close the socket, so give up on silence.
  function listen() {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      socket.onclose = null;
      socket.close();
      reconnect();
    }, SILENCE_MS);
  }

  function open() {
    socket = new WebSocket(`${base.replace(/^http/, 'ws')}/ws`);
    listen();
    socket.onopen = () => socket.send(JSON.stringify({ type: 'auth', code: session.code, token: session.token }));
    socket.onmessage = (event) => {
      if (closed) return;
      listen();
      const message = JSON.parse(event.data);
      if (message.type === 'state') {
        failures = 0;
        onStatus('');
        show(message.state);
      } else if (message.type === 'pending') {
        failures = 0;
        onStatus('Waiting for the host to let you back in…');
      } else if (message.type === 'error') {
        onError(message.message);
      }
    };
    socket.onclose = (event) => {
      if (closed) return;
      if (event.code === 4401) return gone('You are no longer in that room.');
      if (event.code === 4403) return gone('The host did not let you back in.');
      if (event.code === 4404) return gone('Room not found.');
      reconnect();
    };
  }

  async function start() {
    if (closed) return;
    onStatus('Connecting…');
    if (hello.type === 'rejoin') {
      session = hello.seat ?? savedSession();
      sessionStorage.setItem(KEY, JSON.stringify(session));
      open();
      return;
    }
    try {
      const path = hello.type === 'create' ? '/rooms' : `/rooms/${encodeURIComponent(hello.code)}/join`;
      const response = await fetch(base + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: hello.name, game: hello.game }),
        signal: AbortSignal.timeout(10000),
      });
      const data = await response.json().catch(() => ({}));
      if (closed) return;
      if (!response.ok) return gone(data.message || `Server error (${response.status}).`);
      session = { url, code: data.code, playerId: data.playerId, token: data.token };
      sessionStorage.setItem(KEY, JSON.stringify(session));
      if (!data.pending) {
        onStatus('');
        show(data.state);
      }
      open();
    } catch {
      if (!closed) gone('Could not reach the server.');
    }
  }

  function close() {
    closed = true;
    clearTimeout(retry);
    clearTimeout(watchdog);
    socket?.close();
  }

  // Start on the next tick so the caller holds the connection before any callback.
  queueMicrotask(start);

  const connected = () => socket?.readyState === WebSocket.OPEN;

  return {
    send(action) {
      if (!connected()) return onError('Not connected yet.');
      socket.send(JSON.stringify({ type: 'action', action }));
    },
    close,
    leave() {
      if (connected()) {
        socket.send(JSON.stringify({ type: 'leave' }));
        // The server closes the connection once it has handled this. Closing
        // from here straight away can make it throw the message away.
        const leaving = socket;
        socket = null;
        setTimeout(() => leaving.close(), 3000);
      }
      // Leaving between games gives the seat up, except the room creator's.
      // Mid-game anyone can take theirs back.
      const betweenGames = phase === 'lobby' || phase === 'over';
      if (session && betweenGames && session.playerId !== creatorId) forgetSeat(session);
      clearSession();
      close();
    },
  };
}
