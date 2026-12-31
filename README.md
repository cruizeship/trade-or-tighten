# Trade or Tighten

A multiplayer estimation game played as a market. Every question has a numerical
answer: set a range, tighten it, or trade against it. Games have 5 questions and
live in an archive served by the backend.

Plain HTML, CSS and JavaScript with no build step.

## Run locally

```bash
npm start
```

Then open http://localhost:8321. On localhost the site talks to a backend at
`http://localhost:9000`, and `?server=` points it somewhere else. Deployed, it
uses `SERVER_URL` in [`site/js/config.js`](site/js/config.js). Games come from that server,
which offers a sample game while it has none of its own. To play alone, host a
game and join it from other tabs.

```bash
npm test
```

## Deploy to GitHub Pages

1. In the GitHub repo, open Settings → Pages and set **Source** to **GitHub Actions**.
2. Push to `main`. The workflow runs the tests and publishes `site/`.

## Server

The backend address is `SERVER_URL` in [`site/js/config.js`](site/js/config.js).
The API the server must provide, with its database schema, is in
[`docs/backend.md`](docs/backend.md).

## Rules

1. The opener sets a low–high market on the answer.
2. In turn, each player tightens the market (becoming its maker), buys or sells.
   A tighter market stays inside the old one and is narrower.
3. After the first buy or sell, everyone else except the maker buys, sells or passes.
   These later choices stay hidden until the answer is revealed.
4. Scoring, with market `low`–`high`:

| Answer | Buyer | Seller |
|---|---|---|
| Above `high` | + (answer − high) | − (answer − high) |
| Below `low` | − (low − answer) | + (low − answer) |
| Inside | − (high − answer) | − (answer − low) |

After the reveal, each result is rescaled so every question weighs the same:
100 × distance ÷ answer (2 points per year on year questions), capped at ±100.

The host can turn this rescaling off. In the lobby they can also set a turn
timer and remove players.

If the timer runs out while you have to open, tighten or trade a market, the turn
moves on and you lose 10 points. With normalized scores off, you lose 10 points
or 10% of your score, whichever is more. Once trading has started, an undecided
trader is passed for free. All numbers are kept to two decimals.

The maker's score is the opposite of all traders combined. Passing scores 0.
The opening turn rotates each question.
