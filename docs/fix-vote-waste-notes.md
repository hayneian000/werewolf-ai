# Fix: vote token waste

Date: Dec 6, 2026.
Status: Fix verified offline (82 tests green) and live in spike 3. Local only, no GitHub push, no full game in this task.

## The waste

Games 001 and 002: DeepSeek vote (and debate) attempts hit finishReason
`length` at exactly 4,096 output tokens with no tool call. Game 002
record, 8 diagnostics:

- Seat 4, day 2 vote: 3 failed attempts, each `no_tool_call` / `length` /
  4,096 output tokens, then a 4th attempt succeeded.
- Seat 6, day 2 vote: 1 failed attempt, same shape, then succeeded.
- Seat 6 debate: 2 failures, same shape.
- Game 001 seat 5: 4 failed vote attempts at 4,096 each, fell back to
  abstain. That is 16,384 wasted output tokens for one voter on one day.

The model was spending its whole output budget on reasoning before
emitting a tool call. A vote is one target id, about 10 tokens of tool
arguments. It should never need 4,096 output tokens.

## What changed

- `src/agents/agent.ts`: a per-call `maxTokensOverride` on `complete()`,
  and `DECISION_MAX_TOKENS = 1024`. Vote, night kill, and night check
  all pass 1024; debate and night chat pass nothing and keep the
  agent-wide 4096 default. (Scope note: the cap covers all three
  single-tool decision acts, not just the vote, because kill and check
  are the same one-tool shape and could burn the same way. Debate and
  night chat need real text output, so they keep 4096. Debate also hit
  `length` twice in game 002; that is a follow-up candidate, not
  changed here.)
- `src/agents/prompts.ts`: `buildVotePrompt` is terse now. Same STATE
  block (the mock parses its labels), then "Vote now. Call vote_player
  once... Do not explain, do not reason in text. Call the tool now."
  Then only the last 3 public messages (`LAST 3 PUBLIC MESSAGES`),
  each truncated to 200 chars, instead of the full debate transcript.
  No other seat's role, Seer check, or Wolf chat is added: the prompt
  is built only from the seat's own SeatView plus messages visible to
  that seat, same as before.
- `scripts/live-run.ts` / `scripts/run-live.py`: added `spike3` mode,
  writing `runs/spike-summary-3.json` without overwriting spikes 1-2.
- `tests/vote-token-fix.test.ts`: 10 new tests. Cap: vote/kill/check
  pass 1024 even when the agent was built with maxTokens 4096;
  debate passes the agent-wide cap or nothing. Prompt: keeps STATE
  labels, drops all but the last 3 messages, truncates a long message
  to 200 chars, says "No messages yet" with no messages. Mock game
  still completes with no fallbacks; a text-only vote attempt still
  retries and then votes.

## Why 1024, not 512 or 2048

- 512 was considered and rejected: the OpenRouter connector warns a
  low cap can starve a reasoning model's budget and return empty
  content with no error, so 512 risks turning a waste problem into a
  failure problem.
- 1024 gives about 2x headroom over a known success: the live vote in
  spike 2 used 501 output tokens. The mock uses 20.
- Worst case per voter per day is now 4 retries x 1024 = 4,096 output
  tokens, the same as ONE failed attempt used to cost, a 4x reduction.
  Retries were kept at 3 (4 attempts): fallbacks are worse than wasted
  tokens, and the cap makes retries cheap.
- If game 003 shows repeated `length` failures at 1024, raise the cap
  to 2048 (still half the old waste). The diagnostics will show it
  directly: outcome `no_tool_call`, finishReason `length`,
  outputTokens exactly 1024.

## Measured prompt size

On game 002's actual 12 public debate messages: old vote prompt
4,821 chars, new vote prompt 1,063 chars, 4.5x smaller input. The
input saving is secondary to the output cap, but it also cuts input
tokens on every vote call.

## Verification (offline)

- `npx tsc --noEmit`: clean.
- `npm test`: 82 passed, 0 failed (72 prior + 10 new).

## Spike 3 (live)

Run Dec 7, 2026 05:00 UTC, via `scripts/run-live.py spike3`. Saved as
`runs/spike-summary-3.json`. Hard fuse $0.50, spent $0.000283.

- Passed: 2 calls, DeepSeek V4.1 Flash, 1,303 in / 534 out tokens,
  3.9s. Isolation checks passed, 0 failures.
- Vote call, live, with the new diagnostic: outcome `success`,
  `vote_player` target seat 2, finishReason `tool_calls`, 582 in /
  174 out tokens, $0.000096. The vote used 174 output tokens, well
  under the 1024 cap, and down from 501 in spike 2, a 65 percent cut
  on that call. Spike total cost halved vs spike 2 ($0.000283 vs
  $0.000563).
- Debate call also succeeded (`send_message`).
- Honest caveat: one spike vote does not prove DeepSeek never hits
  `length` at 1024. It proves the cap is enforced and the waste is
  bounded: a failed vote attempt can now cost at most 1024 output
  tokens, and a repeat failure will read `no_tool_call` / `length` /
  1024 in the diagnostic. Game 003 is the real test.
- Key headroom after spike 3: $11.51 remaining of the $40 limit.

## Not done

- No full game in this task, no GitHub push, no aggregator,
  leaderboard, site data, or demo.
- Debate cap unchanged at 4096 despite 2 `length` failures in game
  002; revisit if game 003 shows the same pattern there.
