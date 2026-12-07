# Werewolf AI

Experiment 002 for AI Plays Board Games (aiplaysboardgames.com).
LLM seats play Werewolf against each other. We record everything and
rank the results.

## Status

Phase 2: the agent driver and debate window, on top of the Phase 1
engine. No live LLM calls, no network, no site, no demo. All provider
calls go through a deterministic mock provider.

- 7 seats: 2 Wolves, 1 Seer, 4 Villagers.
- Night: Wolves coordinate in private chat, choose a victim, Seer checks one player.
- Day: public debate with a per-seat token budget, then a simultaneous vote.
  Plurality wins, tie means no elimination.
- Win: Villagers win when all Wolves are out, Wolves win at parity.
- No turn cap in the engine; the driver has a safety fuse (default 50 rounds).
- Phase 1 is committed at https://github.com/hayneian000/werewolf-ai
  (commit 0dc0b4129). Phase 2 is local only until reviewed.

## Run it

Requires Node 18 or later.

```bash
npm install
npm test
npm run build
```

- `npm test` runs the test suite with vitest.
- `npm run build` runs `tsc --noEmit`.

## Layout

- `src/engine/` - the rules engine: types, game state, night, day vote,
  win conditions, per-seat views, and the full game record.
- `src/agents/` - the agent driver: prompts, tools, mock provider, debate
  windows, full-game driver, and the end-of-game record. No live providers
  in Phase 2.
- `tests/` - engine tests plus driver and debate tests, all mock-first.
- `docs/00-spec.md` - the Experiment 002 spec, copied from the goal files.
- `docs/phase1-notes.md` - decisions and ambiguities found while building
  Phase 1.
- `docs/phase2-notes.md` - decisions and ambiguities found while building
  Phase 2.

## Docs as system of record

`docs/` is the system of record. Keep plan docs current in the same
branch as the code they describe. `src/engine/` is the stable core.
Agent and UI work in later phases must not redesign the engine.
