# Phase 3 spike notes - first live game

Date: Dec 6, 2026 (run Dec 7, 2026 04:24-04:28 UTC).
Status: Spike passed, one live game completed. Local only, no GitHub push.
Hard fuse for spike + game: $2.00. Spent $0.0358 combined.

## What was wired in

- `src/agents/openrouter.ts` - OpenRouterProvider behind the existing
  ProviderAdapter interface. OpenAI-compatible /chat/completions, tools
  in OpenAI function format, tool_choice always "auto" (Meta endpoints
  support only "auto"), max_tokens 4096 default, usage { include: true }
  so OpenRouter returns usage.cost. Cost comes from usage.cost when
  reported, otherwise from the catalog prices in the same file.
- `src/agents/types.ts` - CompleteResponse gains optional costUsd.
- `src/agents/agent.ts` - costUsd accumulates into SeatUsage like tokens.
- `src/agents/record.ts` / `driver.ts` - buildGameRecord and runGame
  take an optional costNote; live runs pass LIVE_COST_NOTE.
- `tests/openrouter.test.ts` - 6 offline tests with stubbed fetch.
  62 tests total, all green (was 56).
- `scripts/live-run.ts` - spike and game runner, run through
  `scripts/run-live.py`, which obtains the OpenRouter credential
  surrogate from authd and passes it only as a transient environment
  variable of the child process. The key is never printed, logged, or
  written to a file.
- Cost fuse: a wrapper provider trips at the remaining fuse and stops
  the run instead of starting another call.

## Step 1 - Spike: PASSED

Cheapest model first (DeepSeek V4.1 Flash), 2 live calls, 5.3 seconds.

- Isolation checks (offline, before any live call): passed, 0 failures.
  A Villager prompt never contains Wolf chat or a Seer check result; a
  Wolf prompt contains the Wolf chat it should see; the Seer prompt
  contains its own check.
- Vote call: vote_player, target seat 2, 573 in / 409 out tokens,
  $0.000375.
- Debate call: send_message, 721 in / 340 out tokens, $0.000199.
- Spike total: 2 calls, 1,294 in / 749 out tokens, $0.000574.
- Key headroom before the run: $11.61 remaining of the $40 limit.

## Step 2 - One live game: w-20261206-001

Record: runs/w-20261206-001.json. Summary: runs/w-20261206-001-summary.json.

- Seats and roles (fixed, recorded): 0 DeepSeek Wolf, 1 Haiku Villager,
  2 Gemini Seer, 3 Spark Wolf, 4 Luna Villager, 5 DeepSeek Villager,
  6 Haiku Villager. DeepSeek and Haiku repeat, as the spec allows.
- Winner: Wolves, in 2 rounds, 4 minutes 21 seconds.
- Night 1: Wolves (seats 0 and 3, agreeing in private chat) kill seat 4
  (Luna Villager). Seer (seat 2, Gemini) checks seat 1: Not Wolf.
- Day 1: Seer claims openly and clears seat 1. Seats 0, 3, and 5 push
  back, calling the claim a wolf fake-claim. Votes: 0, 1, and 3 vote
  seat 2 out; seat 2 votes seat 5; seat 6 votes seat 5; seat 5 fails
  to vote and abstains by fallback. Seat 2, the real Seer, is eliminated.
- Night 2: Wolves kill seat 5. That is parity (2 Wolves, 2 Villagers),
  so Wolves win. No day 2 debate happened.
- Messages: 12 total (5 Wolf night chat, 3 on night 1 and 2 on night 2;
  7 public debate, all on day 1 - there was no day 2, the game ended
  at night 2).
- Fallbacks: 1. Seat 5 (DeepSeek Villager) failed to produce a valid
  vote_player call in 4 attempts and abstained. Its usage shows 0
  errors, so the attempts returned no vote call rather than a rejected
  one. Cause is not recorded in the record; needs instrumentation if
  it recurs.

## Cost - the $0.05 to $0.20 projection did NOT hold, it was beaten

- Game total: $0.03527 over 30 calls, 44,370 input / 42,321 output tokens.
- Spike + game combined: $0.03584, far under the $2.00 fuse.
- Key after the run: $28.4273 spent of $40, $11.5727 remaining.

Per seat:

| Seat | Model | Role | Calls | In | Out | Cost |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | DeepSeek | Wolf | 9 | 11,969 | 9,003 | $0.00685 |
| 1 | Haiku | Villager | 2 | 3,284 | 1,335 | $0.00100 |
| 2 | Gemini | Seer | 5 | 5,409 | 2,362 | $0.01291 |
| 3 | Spark | Wolf | 6 | 9,051 | 7,435 | $0.00234 |
| 4 | Luna | Villager | 0 | 0 | 0 | $0.00000 |
| 5 | DeepSeek | Villager | 5 | 7,694 | 20,412 | $0.01058 |
| 6 | Haiku | Villager | 3 | 6,963 | 1,774 | $0.00158 |

- Gemini was the most expensive seat ($0.01291) despite only 5 calls:
  $4.12 per 1M output tokens dominates.
- Output tokens dwarf the mock assumption: 42,321 out vs 44,370 in.
  Seat 5 alone produced 20,412 output tokens in 5 calls, almost half
  the game's output. That is reasoning-heavy output on a cheap model,
  so it cost only $0.01058, but a reasoning-heavy Gemini seat would
  cost far more. Cost per game will swing with which model lands the
  chatty seats, not just with call count.
- The projection in the spec (15 to 25 calls) also missed: this game
  took 30 calls, mostly because the Wolves chatted at night and the
  day debate ran several turns per seat.

## Isolation

- No leak observed in the transcript. Wolves coordinated in private
  and then lied in public; the Seer revealed its own check; Villagers
  never saw Wolf chat or Seer checks they should not have.
- Re-check note from Phase 2 still applies: this was one game, and
  the check is prompt construction plus the transcript, not a review
  of provider-side caching. No shared transcript exists between seats;
  each seat has its own agent instance and history.

## Balance

- No conclusion possible from 1 game. Wolves won, and they won by
  lynching the real Seer on day 1, which is a legitimate Werewolf
  outcome, not an engine bug. The spec's balance check (stop and
  retune if either side wins over 70 percent in the first 5 games)
  needs 4 more games before it means anything.

## Open items

- Seat 5's failed vote: 4 attempts, no valid vote_player call, 0
  recorded errors. Instrument the driver to record why a vote attempt
  produced no call (empty reply vs malformed args) before the next
  batch, or it will keep showing up as an unexplained fallback.
- Cost variance: output-token volume, not call count, drives cost.
  The next batch should record cost by model and role, and the
  $0.05 to $0.20 projection should be replaced with a measured range
  after 5 games, not after 1.
- The game ended at night 2 with no day 2 debate. That is correct
  per the rules, but it means short games produce thin debate data.
- Not done in this task, per the brief: no GitHub push, no record
  aggregator, no leaderboard, no site data, no demo, no second game.
