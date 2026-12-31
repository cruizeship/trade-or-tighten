# Backend spec (for `replay-backend`)

The web app uses REST to list games and enter a room, then a WebSocket for play.
The backend needs the `ws` package.

## Layout

| File in replay-backend | Contents |
|---|---|
| `services/marketSocket.js` | WebSocket play |
| `models/marketRoom.js` | Room schema (below) |
| `models/marketGame.js` | Game archive schema (below) |
| `helpers/marketEngine.js` | Copy of [`site/js/engine.js`](../site/js/engine.js) |
| `services/marketService.js` | Load, apply, save |
| `routes/market.js` | The routes below |

In `app.js`, mount it next to Krillion, **before** `app.use(verifyJWT)`
(players have no Replay account):

```js
if (process.env.ENABLE_MARKET === "true") {
  app.use("/api/market", require("./routes/market"));
}
```

`engine.js` is an ES module and the backend is CommonJS on Node 20.17, so in the
copy remove each `export` keyword and add at the bottom:

```js
module.exports = { QUESTIONS_PER_GAME, MAX_POINTS, MAX_PLAYERS, SIDES, pointsFor, settle, createRoom, addPlayer, removePlayer, apply, viewFor, skipAway, syncTimer, tick, newGame, MISS_FLOOR, MISS_SHARE, round2 };
```

## Schemas

A **game** is a numbered set of exactly 5 questions. Players pick one from the
archive, so nobody has to meet a question twice. A question belongs to one game only.

```js
// models/marketGame.js
const mongoose = require("mongoose");

const question = new mongoose.Schema(
  {
    text: { type: String, required: true },
    unit: { type: String, required: true }, // "metres", "thousand km"; exactly "year" for years
    answer: { type: Number, required: true },
    spread: { type: Number, default: null }, // unused; kept so existing game files import
    source: { type: String, default: null }, // where the answer was checked
  },
  { _id: true }
);

const marketGameSchema = new mongoose.Schema(
  {
    number: { type: Number, required: true, unique: true }, // "No. 12"
    title: { type: String, default: "" },
    publishAt: { type: Date, required: true }, // hidden until then
    questions: {
      type: [question],
      validate: [(q) => q.length === 5, "A game has exactly 5 questions."],
    },
  },
  { timestamps: true }
);

// Stops the same question text appearing in two games. It does not catch a
// repeat within one game or a reworded question, so check those when writing.
marketGameSchema.index({ "questions.text": 1 }, { unique: true });

module.exports = mongoose.model("MarketGame", marketGameSchema);
```

```js
// models/marketRoom.js
const mongoose = require("mongoose");

const PHASES = ["lobby", "opening", "tightening", "trading", "reveal", "over"];
const sub = { _id: false, id: false };

// Copied into the room at creation, so editing the bank never changes a live game.
const question = new mongoose.Schema({ id: String, text: String, unit: String, answer: Number }, sub);

// Sent to clients as-is: never put secrets in here.
const player = new mongoose.Schema(
  { id: String, name: String, score: { type: Number, default: 0 }, wins: { type: Number, default: 0 }, connected: { type: Boolean, default: true } },
  sub
);

// Server only: who holds which seat.
const seat = new mongoose.Schema({ playerId: String, tokenHash: String, lastSeenAt: Date }, sub);

const move = new mongoose.Schema({ playerId: String, low: Number, high: Number }, sub);

const marketRoomSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true },
    version: { type: Number, default: 0 },
    game: { type: new mongoose.Schema({ number: Number, title: String }, sub), required: true },
    phase: { type: String, enum: PHASES, default: "lobby" },
    hostId: { type: String, default: null },
    players: { type: [player], default: [] },
    seats: { type: [seat], default: [] },
    questions: { type: [question], default: [] },
    round: { type: Number, default: 0 },
    misses: { type: [new mongoose.Schema({ playerId: String, loss: Number, after: Number }, { _id: false, id: false })], default: [] },
    openerIndex: { type: Number, default: 0 },
    turnId: { type: String, default: null },
    market: { type: new mongoose.Schema({ low: Number, high: Number, makerId: String }, sub), default: null },
    history: { type: [move], default: [] },
    firstTrade: { type: new mongoose.Schema({ playerId: String, side: String }, sub), default: null },
    trades: { type: mongoose.Schema.Types.Mixed, default: {} }, // playerId -> "buy" | "sell" | "hold"
    result: { type: mongoose.Schema.Types.Mixed, default: null }, // { answer, trades, deltas }
  },
  // minimize: false keeps the empty `trades` object, which the engine relies on.
  { timestamps: true, minimize: false }
);

// Delete rooms a day after the last change.
marketRoomSchema.index({ updatedAt: 1 }, { expireAfterSeconds: 86400 });

module.exports = mongoose.model("MarketRoom", marketRoomSchema);
module.exports.PHASES = PHASES;
```

## Routes

All under `/api/market`. Send `Cache-Control: no-store`. Errors are
`{ "success": false, "message": "..." }`; the client shows `message` to the player.

| Method and path | Body | Success |
|---|---|---|
| `GET /games?before=<number>` | | `200 { games, more }` |
| `POST /rooms` | `{ name, game }` | `201 { code, playerId, token, state }` |
| `POST /rooms/:code/join` | `{ name }` | `200 { code, playerId, token, state }`, or `202 { code, playerId, token, pending: true }` |

Status codes: `400` bad input, `404` no such room or game, `409` not allowed,
`429` rate limited.

### Play: WebSocket at `/api/market/ws`

The server attaches to the HTTP server in `index.js` (needs the `ws` package):

```js
const server = app.listen(PORT, ...);
if (process.env.ENABLE_MARKET === "true") require("./services/marketSocket").attach(server);
```

| From | Message |
|---|---|
| client, first | `{ "type": "auth", "code", "token" }` |
| client | `{ "type": "action", "action": { ... } }` or `{ "type": "leave" }` |
| server | `{ "type": "state", "state" }` whenever the room changes |
| server | `{ "type": "ack" }`, `{ "type": "error", "status", "message" }`, `{ "type": "ping" }` |

Close codes: `4401` not in the room, `4404` no such room; the client then drops
its session. It reconnects after any other close. A move is pushed at once to
everyone on the same dyno; a once-a-second check per open room delivers turn
timers, presence and moves made on other dynos.

### Archive

`GET /games` lists published games (`publishAt <= now`), newest number first, 30
per page. `before` returns games with a lower number; `more` says whether there
are older ones. Never include questions here.

```json
{ "games": [{ "number": 12, "title": "Deep space", "date": "2026-12-30T00:00:00.000Z" }], "more": true }
```

**Sample game:** while no game is published, the list is just
`{ "number": 0, "title": "Sample game", "date": null }`, and `POST /rooms` accepts
`game: 0` with 5 built-in questions. No route returns answers.

`POST /rooms` takes `game`, the game number. Reject unpublished or unknown ones
with `404`.

### Actions

Every action carries `round`. Reject with `409` if it differs from the room's.

```json
{ "type": "start", "round": 0 }
{ "type": "set_market", "round": 0, "low": 50, "high": 100 }
{ "type": "trade", "round": 0, "side": "buy" }
{ "type": "next", "round": 0 }
```

`set_market` is used both to open and to tighten. `side` is `buy`, `sell` or `hold`.

```json
{ "type": "new_game", "round": 4, "game": 13 }
```

`new_game` is for the host once the phase is `over`. It loads that game into the
same room and returns everyone to the lobby with scores at 0, keeping the code,
seats, settings and each player's `wins`. Players who left on purpose are dropped, along with their
seats. Reject unpublished or unknown games with `404`.

### State

The return value of `viewFor(room, playerId)`, plus `version`:

```jsonc
{
  "version": 7,
  "code": "KQFM",
  "game": { "number": 12, "title": "Deep space" },
  "hostId": "p1",
  "phase": "tightening",
  "round": 0,
  "totalRounds": 5,
  "players": [{ "id": "p1", "name": "Sam", "score": 0, "wins": 0, "connected": true }],
  "question": { "id": "…", "text": "…", "unit": "bones" }, // null in the lobby; never has the answer
  "turnId": "p2",                                          // null while trading and at reveal
  "market": { "low": 50, "high": 100, "makerId": "p1" },   // or null
  "history": [{ "playerId": "p1", "low": 50, "high": 100 }],
  "firstTrade": null,                                      // { playerId, side }
  "decided": [],                                           // who has traded, not what
  "yourTrade": null,
  "result": null                                           // at reveal: { answer, trades, deltas }
}
```

### Host options

```json
{ "type": "settings", "round": 0, "turnSeconds": 30, "normalize": true }
{ "type": "kick", "round": 0, "playerId": "p3" }
```

**The creator** (`creatorId`, the first player) keeps their seat when they leave,
even in the lobby. Someone else stands in as host while they are gone, and they
get it back on return. Other players who leave the lobby give up their seat.

`settings` is lobby only; `turnSeconds` is `0` (off) or 5 to 3600. `kick` works at
any time and must also delete that player's seat. State includes `settings`, and
`msLeft`, the time left on the turn (`null` when no timer is running).

The room also stores `settings`, `misses` (this round's timer penalties), `passes`, `turnEndsAt` and `timerKey`. Call
`tick(room, Date.now())` on every once-a-second check and before applying a move,
and `syncTimer(room, Date.now())` after applying one.

### Taking a seat back

Joining with the name of a seat that has been quiet for 10 s creates a claim
(`claims: [{ playerId, tokenHash, at }]`, lapsing after 2 minutes) instead of a
new player. The claimant's socket gets `{ "type": "pending" }` until the host
sends `{ "type": "admit", "round", "playerId", "allow" }`; any other player may
answer for the host's own seat. Allowing moves the seat to the new token, so the
old one stops working. Denying closes the claimant with `4403`. If no other
player is connected, the seat is handed over at once. State includes `claims`
(`[{ playerId, name }]`) only for whoever may answer.

## Service rules

- **Room code:** 4 letters from `ABCDEFGHJKMNPQRSTUVWXYZ`, using
  `crypto.randomInt`. Retry on a duplicate-key error. Upper-case the incoming code.
- **Identity:** `playerId = crypto.randomUUID()`,
  `token = crypto.randomBytes(24).toString("hex")`. Store only the SHA-256 of the
  token. The player id comes from the token, never from the request body.
- **Questions:** at creation, copy the game's five into the room as
  `{ id, text, unit, answer }` and call
  `createRoom(code, { number, title, questions })`.
- **Concurrent moves:** several people trade at once. Read the room with
  `.lean()`, apply the engine, then write only if the version is unchanged:
  `updateOne({ code, version }, { $set: { ...changed, version: version + 1 } })`.
  If nothing matched, re-read and retry (up to 10 times). This needs no
  in-memory state, so it survives restarts and multiple dynos.
- **Never return the room document.** Always respond with `viewFor`; the document
  holds answers, hidden trades and token hashes.
- **Presence:** on each check, for connected seats, update that seat's `lastSeenAt` if it is
  more than 5 s old (no version bump). Treat a seat as away after 45 s. When
  someone is away, call `skipAway(room, awayIds)` and save if it returns `true`;
  set each player's `connected` to match. This leaves time to
  reload or reconnect.
- **Leave:** `removePlayer(room, id)`. In the lobby, also delete the seat. Mid-game
  the seat stays; set its `lastSeenAt` to the epoch so it is skipped at once.
- **Rate limits:** as in `routes/krillion.js`, keyed by room and player, not IP.
  Limit room creation globally.

## Scoring

`pointsFor` and `settle` in the engine do this; nothing is stored per question.

1. Distance won or lost is measured from the range, as in the rules.
2. After the reveal it is rescaled: `points = 100 × distance / |answer|`. A miss
   of 10% of the answer is 10 points, whether the answer is 40 or 40 million.
3. Year questions use `points = 2 × years`. Store their unit as exactly `"year"`.
4. Each trade is rounded to the hundredth and capped at ±100. The maker gets the
   negated total, so every round sums to zero.

An answer of 0 uses a divisor of 1, so avoid questions with answers at or near 0.

## Game archive content

The web app contains no questions.
[`seed-games.json`](seed-games.json) has 3 games of 5 to import. If this repo is
public, so are those answers, so write new games for real play.

With the host's `normalize` option off, points are the plain distance, uncapped.

## Scoring checks

Market 50–100, one buyer, one seller, unit not `year`. Use these as tests.

| Answer | Buyer | Seller | Maker |
|---|---|---|---|
| 120 | +17 | −17 | 0 |
| 101 | +1 | −1 | 0 |
| 100 | 0 | −50 | +50 |
| 70 | −43 | −29 | +72 |
| 50 | −100 | 0 | +100 |
| 30 | −67 | +67 | 0 |
