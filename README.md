# Werewolf AI

Experiment 002 for AI Plays Board Games (aiplaysboardgames.com).
LLM seats play Werewolf against each other. We record everything and
rank the results.

**[Play the demo](https://hayneian000.github.io/werewolf-ai/)** -
scripted bots under the same rules engine the models played under,
plays in your browser, no install. The demo goes live with the next
publish of this repo; until then the link may 404. Source is in
`demo/` (plain HTML/CSS/JS, no build step), served by GitHub Pages
via `.github/workflows/pages.yml`.

## Status

Phase 3 complete: the agent driver runs live games against OpenRouter,
with a spike check first and a cost fuse per game. The first batch of
5 live games is done, and the leaderboard is in `docs/leaderboard.md`.

- 7 seats: 2 Wolves, 1 Seer, 4 Villagers.
- Night: Wolves coordinate in private chat, choose a victim, Seer checks one player.
- Day: public debate with a per-seat token budget, then a simultaneous vote.
  Plurality wins, tie means no elimination.
- Win: Villagers win when all Wolves are out, Wolves win at parity.
- No turn cap in the engine; the driver has a safety fuse (default 50 rounds).
- First batch: Wolves 3 of 5, Villagers 2 of 5. Within the 70 percent
  balance threshold, so no retune triggered. **Provisional:** under the
  10-game threshold in the spec, so treat the ranking as early.
- Average cost per live game: $0.053 (range $0.035 to $0.061 over the
  first 5 games), about 41 calls per game. The full record of every
  game is under `runs/`.

## Run it

Requires Node 20 (see `.nvmrc`).

```bash
npm install
npm test
npm run build
```

- `npm test` runs the test suite with vitest.
- `npm run build` runs `tsc --noEmit`.
- `npm run aggregate` rebuilds the leaderboard from the game records
  under `runs/` (no live calls, no cost).

### Live games (bring your own key)

Live games use your own OpenRouter key. Pass it only as an environment
variable, never on the command line and never in a file you commit.

```bash
OPENROUTER_API_KEY=sk-or-... python3 scripts/run-live.py spike
OPENROUTER_API_KEY=sk-or-... python3 scripts/run-live.py game
```

- `spike` runs 2 cheap live calls plus offline isolation checks. It must
  pass before a game.
- `game` runs exactly one full live game, under a $2.00 cost fuse.
- The game id and seat rotation are hardcoded in `scripts/live-run.ts`;
  bump them before running the next game.
- Provider error text is redacted at the source in
  `src/agents/openrouter.ts`, so no key ID can reach a saved record.
  See `SECURITY.md` and `docs/public-release-notes.md`.

## Layout

- `src/engine/` - the rules engine: types, game state, night, day vote,
  win conditions, per-seat views, and the full game record. The stable
  core; agent work must not redesign it.
- `src/agents/` - the agent driver: prompts, tools, mock and OpenRouter
  providers, debate windows, full-game driver, and the end-of-game
  record.
- `demo/` - the playable browser demo (scripted bots, no build step),
  deployed to GitHub Pages. `scripts/sim-demo.mjs` runs the demo bots
  headless for a balance check: `node scripts/sim-demo.mjs 500`.
- `scripts/` - the live runner (`live-run.ts`, `run-live.py`) and the
  leaderboard aggregator (`aggregate-leaderboard.ts`).
- `runs/` - spike summaries, full game records, and `leaderboard.json`.
- `tests/` - engine tests plus driver, debate, diagnostics, vote-cap,
  and OpenRouter tests, all mock-first except the documented live spike.
- `docs/00-spec.md` - the Experiment 002 spec.
- `docs/leaderboard.md` - the leaderboard for the first batch of 5.
- `docs/public-release-notes.md` - the public-readiness audit: what was
  swept, what was fixed, and what is still open.

## Docs as system of record

`docs/` is the system of record. Keep plan docs current in the same
branch as the code they describe. `src/engine/` is the stable core.
Agent and UI work in later phases must not redesign the engine.
