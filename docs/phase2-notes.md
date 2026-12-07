# Phase 2 notes

Date: Dec 6, 2026. Agent driver and debate window, on top of the Phase 1
engine. No live LLM calls, no network, no spend. All provider calls go
through a deterministic mock provider. Local only: do not push without
review (see AGENTS.md).

## What was built

- `src/agents/types.ts` - provider interface, transcript, tool
  definitions, usage accounting, chat message type. Shape follows the
  Axis and Allies agent package where it fits.
- `src/agents/tools.ts` - tool definitions and dispatch for choose_kill,
  check_player, send_message, end_debate, end_night_chat, vote_player.
  Day debate is public only in v1 (non-"all" recipients rejected). Wolf
  night chat is wolves only (non-"wolves" recipients rejected). Chat text
  is non-empty and at most 500 characters, same as Axis and Allies.
- `src/agents/prompts.ts` - prompt builders. Every prompt is built only
  from the seat's own SeatView plus chat messages visible to that seat.
  Every prompt carries a machine-readable STATE block (Seat, Role, Round,
  Phase, Living, Wolf partners, Revealed roles, Your Seer checks) that
  the mock provider parses.
- `src/agents/agent.ts` - `WerewolfAgent`: one provider round-trip per
  act (night chat, night kill, night check, debate, vote), private
  history windowed to the last 4 turns, usage totals plus debate and
  night-chat breakouts. The mock provider needs no API key; every real
  provider will.
- `src/agents/mock.ts` - `MockProvider`: deterministic, one instance per
  seat, handler closes over that seat's scripted behaviour. The default
  handler picks the lowest living legal target. Fixed usage per call
  (100 input / 20 output tokens), cost always 0.
- `src/agents/debate.ts` - `DebateLedger` and `runDebateWindow`, following
  the Axis and Allies diplomacy window shape: round-robin turns, token
  budget per seat per window (2500 per day, 1000 per Wolf per night),
  backstop 12 turns, 2 strikes for fully-rejected turns. Only round-trips
  that produce an accepted message or an end signal are charged.
- `src/agents/driver.ts` - `runGame`: night (Wolf chat, Wolf kills, Seer
  check, resolve), day debate, vote, resolve, repeat until a team wins.
  Retries with error feedback, then deterministic fallbacks that are
  recorded, never hidden: Wolf kill falls back to the lowest living
  non-Wolf seat, a vote falls back to abstain, a Seer check is skipped
  (the check is optional in the engine). Safety fuse: maxRounds, default
  50. This is a driver fuse, not a game rule: the engine has no turn cap.
- `src/agents/record.ts` - `buildGameRecord`: the engine record plus
  debate and Wolf-chat messages, per-seat usage, model labels, and
  fallbacks. The cost note says in plain text that all costs are mock.
- `src/agents/index.ts` - public exports.
- `tests/agent.test.ts` (17 tests) - prompt isolation, mock behaviour,
  usage accounting, debate window and budget, tool validation.
- `tests/driver.test.ts` (9 tests) - full mock games, tie votes,
  fallbacks, driver guards. Phase 1 engine tests (30) still pass
  untouched: 56 tests total.

## Decisions and spec ambiguities

1. **Wolf night chat exists.** The spec says Wolves choose a victim
   "together, in private chat", and the record contract lists "Wolf
   private chat". Phase 1 had no chat engine, so Phase 2 adds one short
   Wolf-only window each night before the kill choice, using the same
   machinery as the day debate. One round-robin pass, same tools
   (send_message, end_night_chat), budget 1000 tokens per Wolf per night.
2. **Budget is per window, not per day.** The day debate budget (2500)
   and the night chat budget (1000) are separate allowances. A Wolf
   that talks a lot at night does not lose debate budget the next day.
3. **A silent Seer is not a fallback.** The Seer check is optional in
   the engine, so a Seer that returns no check_player call simply means
   tonight has no check. Nothing is recorded as a fallback.
4. **A silent Wolf or voter is a fallback.** The engine throws without
   a Wolf vote and without every living vote, so the driver must deliver
   one: lowest living non-Wolf victim, or abstain. Both are recorded in
   the record's fallbacks list.
5. **Vote retries re-prompt.** A rejected vote is recorded into the
   agent's history and the vote is re-asked with a fresh seat view, up
   to maxRetries (default 3). The valid prefix rule from Axis and
   Allies does not apply here: each step is a single tool call.
6. **Day elimination events carry the day's round, not the next one.**
   `resolveDay()` increments the round when the game continues, so the
   driver captures the round before resolving. Same pattern as the
   night kill event.
7. **Mock usage is fixed at 100 in / 20 out per call.** Real token
   counts will replace these when a live provider is wired in. The
   record labels them mock, and cost is always 0 USD.
8. **No turn cap in the engine, fuse in the driver.** A game that ties
   every vote could loop in theory. The driver throws
   MaxRoundsExceeded after 50 rounds (configurable). This is a safety
   fuse for runaway runs, not a game rule, and it must never be
   presented as one.

## Isolation: how it is enforced and tested

- Prompts are built from `seatView()` (engine-filtered) plus ledger
  messages filtered by channel: public for everyone, wolves-only for
  Wolves. The prompt builder never touches `record()`.
- Tests assert a Villager prompt never contains a Seer check result or
  Wolf chat text, a Wolf kill prompt never contains a Seer check result,
  and a Villager prompt lists no Wolf partners.
- What is NOT tested yet: a live provider leaking through prompt
  caching or a shared transcript. Mock-only in Phase 2, so there is no
  shared transcript to leak through. A live-provider review must
  re-check this before any real game.

## Not in Phase 2

- Live providers (OpenRouter, Anthropic, OpenAI, Meta). The interface
  is compatible with the Axis and Allies ProviderAdapter shape, but no
  adapter exists yet.
- Record aggregator, leaderboard, moments, site data, demo.
- Any GitHub push. Phase 1 is committed at
  https://github.com/hayneian000/werewolf-ai (commit 0dc0b4129).
  Phase 2 is local only until reviewed.

## Open for Phase 3

- Wire a live provider and measure real cost per game against the
  spec's $0.05 to $0.20 projection. The first 5 live games replace the
  estimate.
- Balance check: stop and retune if Wolves win more than 70 percent
  or Villagers win more than 70 percent in the first 5 games.
- Record aggregator and leaderboard: win rate overall and per role,
  Seer accuracy, deception and detection stats, Provisional under 10
  games.
- Whether the Wolf night chat budget (1000) is the right size once
  real models talk: too small and Wolves cannot coordinate, too large
  and it dominates cost.
- Whether tied votes need a real rule (revote, sudden death) once
  live games show how often ties happen. The engine has none in v1.
