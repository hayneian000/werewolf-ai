# Game 002 notes - second live game

Date: Dec 6, 2026 (run Dec 7, 2026 04:45-04:50 UTC).
Game id: w-20261206-002. Record: runs/w-20261206-002.json.
Summary: runs/w-20261206-002-summary.json.
Status: Completed, Wolves won. Local only, no GitHub push, no batch.

## Assignment (rotated from game 001)

Game 001 was: 0 DeepSeek Wolf, 1 Haiku Villager, 2 Gemini Seer,
3 Spark Wolf, 4 Luna Villager, 5 DeepSeek Villager, 6 Haiku Villager.
Game 002 gives the Wolf seats to different models (Haiku and Gemini)
and the Seer seat to a different model (Spark):

- 0 Claude Haiku 5.5, Wolf
- 1 GPT-5.6 Luna, Villager
- 2 Muse Spark 1.3 Contributor, Seer
- 3 Gemini 3.8 Flash, Wolf
- 4 DeepSeek V4.1 Flash, Villager
- 5 Claude Haiku 5.5, Villager
- 6 DeepSeek V4.1 Flash, Villager

Haiku and DeepSeek repeat, as the spec allows. Budgets unchanged:
2500 tokens per seat per day debate, 1000 per Wolf per night chat.
Hard fuse $2.00 for this game.

## Result

- Winner: Wolves, in 3 rounds, 5 minutes 18 seconds (317,840 ms).
- Night 1: Wolves (seats 0 and 3) kill seat 5 (Haiku Villager).
  Seer (Spark, seat 2) checks seat 0: Wolf.
- Day 1: Seer claims openly, guilty check on seat 0. Seat 3, the
  other Wolf, backs the check immediately, calling it the only
  rational play. Votes 1, 2, 3, 4, and 6 eliminate seat 0, a Wolf.
  Seat 0 votes seat 2. No fallbacks.
- Night 2: Lone Wolf (seat 3) kills seat 1 (Luna Villager).
  Seer checks seat 1: Not Wolf (wasted, seat 1 is now dead).
- Day 2: Seer says the pool is 3, 4, 6, and pushes seat 6 for
  silence. Votes 2, 3, and 4 eliminate seat 6, a Villager.
  Seat 6 votes seat 4.
- Night 3: Lone Wolf kills seat 2, the Seer. Seer checks seat 3
  before dying: Wolf. That leaves 1 Wolf (seat 3) and 1 Villager
  (seat 4), so Wolves win at parity. No day 3.
- Messages: 14 total (2 Wolf night chat, 12 public debate).
- Fallbacks: 0.

## Cost

- Game total: $0.05786 over 43 calls, 61,649 input / 49,066 output
  tokens. Under the $2.00 fuse. Spike cost was counted separately
  in the runner ($0.00057), combined $0.05843.
- Projection check: $0.05 to $0.20 per game HELD for this game.
  Game 001 was $0.03527 (below the range), game 002 is $0.05786
  (inside it). Two-game range so far: $0.035 to $0.058.
- Call count projection (15 to 25) missed again: 43 calls, same
  as game 001's 30 calls being over. Debate turns and night chat
  drive call count, not just seats and rounds.

Per seat:

| Seat | Model | Role | Calls | In | Out | Cost |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | Haiku | Wolf | 4 | 5,952 | 1,132 | $0.00116 |
| 1 | Luna | Villager | 4 | 3,864 | 485 | $0.00149 |
| 2 | Spark | Seer | 8 | 12,842 | 7,425 | $0.00270 |
| 3 | Gemini | Wolf | 13 | 13,468 | 5,312 | $0.03002 |
| 4 | DeepSeek | Villager | 9 | 16,927 | 18,297 | $0.01196 |
| 5 | Haiku | Villager | 0 | 0 | 0 | $0.00000 |
| 6 | DeepSeek | Villager | 5 | 8,596 | 16,415 | $0.01052 |

- Gemini was again the most expensive seat ($0.03002, over half
  the game cost) on 13 calls, at $4.12 per 1M output tokens.
  Seat 3 made the most calls, including Wolf night chat and
  debate turns.
- DeepSeek seats produced the most output tokens (18,297 and
  16,415) at a cheap per-token price, so they cost less than
  Gemini despite more output.
- Key after the run: $28.4857 spent of $40, $11.5143 remaining.

## Diagnostics - the seat 5 hypothesis is confirmed

Game 001, seat 5 (DeepSeek Villager), failed to vote in 4 attempts
with 0 errors. The fix note guessed each attempt spent its 4,096
output-token cap on reasoning and returned text only, finish
reason length. Game 002 proves that pattern in the record:

- Seat 4 (DeepSeek Villager), day 2 vote: 3 failed attempts,
  each outcome no_tool_call, finishReason length, outputTokens
  exactly 4,096, toolCalls empty. A 4th attempt then succeeded
  and seat 4 voted seat 6.
- Seat 6 (DeepSeek Villager), day 2 vote: 1 failed attempt,
  same shape, no_tool_call, length, 4,096 output tokens, then
  a successful vote for seat 4.
- Seat 4 also had a debate diagnostic: malformed_args on a
  send_message call (round 1, attempt 1). Seat 3 had the same
  debate diagnostic. Seat 6 had two debate diagnostics, both
  no_tool_call with finishReason length and 4,096 output tokens.
- Total diagnostics in the record: 8. Four vote failures (all
  DeepSeek, all no_tool_call / length / 4,096 out), two debate
  no_tool_call failures (same shape), and two debate
  malformed_args. The DeepSeek reasoning-cap pattern hits debate
  turns as well as votes.
- No fallbacks resulted: every voter eventually produced a valid
  vote, so the fallbacks list is empty. The diagnostics are in
  the game record under attemptDiagnostics.

Implication: DeepSeek vote attempts can burn a full 4,096-token
call on reasoning and return no tool call. With 4 retries, that
is up to 16,384 wasted output tokens per voter per day. A fix
for the next batch could be a lower max_tokens for vote calls,
a shorter vote prompt, or fewer retries, but none of those is
authorized yet. Do not change maxTokens mid-batch without a
decision; note it as an open item.

## Balance

- Wolves have now won 2 of 2 games. That is game 2 of 5 for the
  spec's balance check (stop and retune if either side wins over
  70 percent in the first 5). 2 of 2 is 100 percent so far, but
  n=2 is too small to conclude anything, and both wins were
  legitimate play, not engine bugs: game 001 lynched the real
  Seer on day 1, game 002 lynched one Wolf, then the Seer was
  killed at night 3 and parity followed.
- No isolation leak observed in the transcript. The Seer revealed
  its own checks, Wolves coordinated in private and lied in
  public, Villagers never saw Wolf chat or Seer checks they
  should not have.

## Not done

- No second game in this task, no GitHub push, no aggregator,
  leaderboard, site data, or demo.
