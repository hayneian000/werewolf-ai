# Werewolf AI

Experiment 002 for AI Plays Board Games (aiplaysboardgames.com).
LLM seats play Werewolf against each other. We record everything and
rank the results.

## Status

Phase 1 only: the pure deterministic rules engine. No agents, no LLM
calls, no network, no site, no demo.

- 7 seats: 2 Wolves, 1 Seer, 4 Villagers.
- Night: Wolves choose a victim, Seer checks one player.
- Day: simultaneous vote, plurality wins, tie means no elimination.
- Win: Villagers win when all Wolves are out, Wolves win at parity.
- No turn cap in v1.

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
- `tests/` - engine tests. No mocks for providers, because there are no
  providers in Phase 1.
- `docs/00-spec.md` - the Experiment 002 spec, copied from the goal files.
- `docs/phase1-notes.md` - decisions and ambiguities found while building
  Phase 1.

## Docs as system of record

`docs/` is the system of record. Keep plan docs current in the same
branch as the code they describe. `src/engine/` is the stable core.
Agent and UI work in later phases must not redesign the engine.
