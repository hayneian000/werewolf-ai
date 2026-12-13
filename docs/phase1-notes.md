# Phase 1 notes

Date: Dec 6, 2026. Engine only. No agents, no site, no demo, no spend.

## What was built

- `src/engine/types.ts` - roles, teams, phases, players, Seer checks,
  night kills, day votes, events, public state, per-seat view, full record.
- `src/engine/game.ts` - `WerewolfGame`: role assignment, night kill,
  Seer check, day vote, win conditions, reveal rules, per-seat views.
- `src/engine/index.ts` - public exports.
- `tests/engine.test.ts` - deterministic tests, no network, no LLM calls.

## Decisions and spec ambiguities

The spec left these points open. Each decision below is what the
engine does, so Phase 2 can rely on it or ask the maintainer to change it.

1. **Seer cannot check itself.** The spec says the Seer checks one
   living player. A self-check tells the Seer nothing it does not
   already know, so the engine rejects it.
2. **A Seer check is optional each night.** The spec reads as if the
   Seer checks every night, but the engine resolves a night without a
   check. This avoids a deadlock if the Seer agent fails to act.
   Phase 2 must still prompt the Seer every night.
3. **Wolves cannot kill a fellow Wolf.** The spec does not say this
   in so many words, but a Wolf killing a Wolf is not a meaningful
   move in this game, so the engine rejects it.
4. **A seat may vote for itself.** The spec says a vote is for one
   living player, with no exclusion, so self-votes are allowed.
5. **A night needs at least one Wolf vote to resolve.** If no Wolf
   names a victim, `resolveNight()` throws instead of inventing a
   victim. Phase 2 must make sure a Wolf vote always arrives.
6. **A day needs every living seat to vote to resolve.** Abstaining
   is an explicit vote with a null target, not silence. A missing
   vote throws instead of being read as an abstain.
7. **Parity is wolves >= villagers.** The win check runs after every
   night kill and every day elimination, so the game ends the moment
   parity is reached, not at the end of the next phase.
8. **The game starts at night, round 1.** There is no day 0.
9. **Round numbers follow the night.** Night kills in round N and the
   day vote in round N share the round number. The round only
   increments after a day resolves without a win.
10. **A tied vote is decided by the first Wolf to act.** With two
    Wolves a disagreement is always 1-1, so the first submission wins.
    The kill record flags `decidedByTieBreak` when this happens.
11. **`record()` is internal while the game is live.** It returns the
    full record, including roles, Seer checks, and Wolf choices, even
    before the game ends. Callers must not show it to seats. Use
    `seatView()` for prompts. After the game ends, every role is
    revealed and the record is public, as the spec requires.
12. **No turn cap.** The spec says no turn cap in v1, and the engine
    adds none. A game can in theory loop forever on tied votes. A cap,
    if one is ever wanted, belongs in a later phase, not invented here.

## Not in Phase 1

- Day debate and chat. The engine has no chat state yet. The vote
  step is in scope, the debate window is Phase 2.
- Agent driver, providers, token budgets, cost accounting.
- Record aggregator, leaderboard, moments, site data, demo.
- Any GitHub repo or push. The maintainer creates the repo later.
