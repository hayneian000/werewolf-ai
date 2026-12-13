# Game 004 notes - fourth live game

Date: Dec 6, 2026 (run Dec 7, 2026 05:47-05:52 UTC).
Game id: w-20261206-004. Record: runs/w-20261206-004.json.
Summary: runs/w-20261206-004-summary.json.
Status: Completed, Villagers won. Local only, no GitHub push, no batch.

## Assignment (rotated from game 003)

Game 003 was: 0 Gemini Villager, 1 Luna Wolf, 2 Spark Villager,
3 DeepSeek Wolf, 4 Haiku Seer, 5 Gemini Villager, 6 Luna Villager.
Game 004 moves Wolf seats to 2 and 6 and the Seer seat to 0, and
gives the Wolf seats to Spark and Luna and the Seer seat to DeepSeek:

- 0 DeepSeek V4.1 Flash, Seer
- 1 Gemini 3.8 Flash, Villager
- 2 Muse Spark 1.3 Contributor, Wolf
- 3 Claude Haiku 5.5, Villager
- 4 Gemini 3.8 Flash, Villager
- 5 Muse Spark 1.3 Contributor, Villager
- 6 GPT-5.6 Luna, Wolf

No model repeats the same role in the same seat as game 003. Budgets
unchanged: 2500 tokens per seat per day debate, 1000 per Wolf per
night chat, decision acts capped at 1,024. Hard fuse $2.00.

## Spike fix, second one

The spike failed again on rotation: with the Seer at seat 0, the
isolation check had the Seer check seat 0, itself ("the Seer cannot
check itself"). Fixed by deriving CHECK_TARGET from GAME_ROLES
(first Wolf seat) and using it in both submitSeerCheck and the
prompt leak checks. Spike then passed: isolation checks 0 failures,
vote success at 150 output tokens, debate send_message success,
$0.00047. The spike helpers are now fully role-driven (SEER_SEAT,
CHECK_TARGET, SPIKE_SEAT all derived from GAME_ROLES).

## Result

- Winner: Villagers, in 2 rounds, 5 minutes 20 seconds (319,958 ms).
  First Villager win of the batch; the Wolves 3-game streak is broken.
- Night 1: Wolves (seats 2 and 6) kill seat 3, a Villager. Seer
  (DeepSeek, seat 0) checks seat 1: Not Wolf.
- Day 1: Seer claims openly with the correct check, no counter-claim,
  and the table treats seat 0 as uncontested Seer. Votes 1, 4, 5
  eliminate seat 6, a Wolf. Seat 2 votes seat 5, seat 6 votes seat 5.
- Night 2: Lone Wolf (seat 2) kills seat 0, the Seer. The Seer's
  round 2 check (seat 2: Wolf) died with it, never shared in debate.
- Day 2: Seat 4 reasons from day 1 that dead Wolf 6 was framing the
  lynch as 4 vs 5 to protect seat 2. Seats 1 and 4 vote seat 2.
  Seats 2 and 5 both fail to vote (see Diagnostics) and abstain.
  Seat 2 eliminated, a Wolf. All Wolves dead, Villagers win.
- Messages: 13 total (2 Wolf night chat, 11 public debate).
- Fallbacks: 2 (seat 2 and seat 5, both round 2 votes, abstain
  after 4 failed attempts).

## Cost

- Game total: $0.06106 over 46 calls, 60,069 input / 40,047 output
  tokens. Under the $2.00 fuse. Spike $0.00047, combined $0.06153.
- Projection check: $0.05 to $0.20 per game HELD. Four-game range
  so far: $0.035 to $0.061. Most expensive game yet, driven by
  Spark output volume (see below).
- Call count projection (15 to 25) missed again: 46 calls.

Per seat:

| Seat | Model | Role | Calls | In | Out | Cost |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | DeepSeek | Seer | 6 | 8,053 | 5,331 | $0.00487 |
| 1 | Gemini | Villager | 6 | 7,012 | 5,069 | $0.02427 |
| 2 | Spark | Wolf | 12 | 18,051 | 10,380 | $0.00376 |
| 3 | Haiku | Villager | 0 | 0 | 0 | $0.00000 |
| 4 | Gemini | Villager | 6 | 7,435 | 4,417 | $0.02214 |
| 5 | Spark | Villager | 10 | 14,520 | 14,130 | $0.00403 |
| 6 | Luna | Wolf | 6 | 4,998 | 720 | $0.00199 |

- Gemini seats were again the most expensive ($0.02427 and $0.02214)
  at $4.12 per 1M output tokens. Spark produced the most output
  (10,380 and 14,130 tokens) at a cheap price.
- Haiku (seat 3) had 0 calls: killed night 1 before debating.
- Key headroom: check key-info before game 005; about $11.40
  remaining after this game.

## Diagnostics - Spark is now the systematic length-failure model

Game 004 record, 18 diagnostics, the worst of the batch:

- Vote length failures at the 1024 cap: 10, ALL Spark.
  Seat 5 round 1: 2 failures (1059, 1062 out), then succeeded on
  attempt 2. Seat 2 round 2: 4 failures (1056-1065 out), abstain.
  Seat 5 round 2: 4 failures (1058-1069 out), abstain.
- Debate: 1 no_tool_call / length failure (seat 5, round 2,
  4,227 output tokens, past the 4096 debate cap), plus 7 debate
  malformed_args diagnostics (DeepSeek seat 0 x2, Gemini seats 1
  and 4 x2 each, Spark seat 2 x1). All retried successfully.
- DeepSeek, the model the 1024 cap was built for, had ZERO vote
  length failures in games 003 and 004. The cap fixed DeepSeek
  and the failure moved to Spark, which consistently burns about
  1,060 output tokens of reasoning before emitting a vote tool
  call, just over the cap, on every attempt.
- Wasted output on failed votes: about 10,634 tokens, roughly
  $0.0034 at Spark prices. Bounded, but two abstains on a LYLO
  day is a real game effect: with seats 2 and 5 voting, day 2
  could have gone differently, though the Villagers won anyway
  because seats 1 and 4 both voted the Wolf.

Implication: the fix note's trigger for raising the cap to 2048
is now met twice over (4 failures in game 003, 10 in game 004,
all Spark, all at 1024). Raising the cap is NOT done in this task
(no retuning); it is a decision for the next batch. Note the
tradeoff the fix note already flagged: 2048 halves the old waste
but doubles the per-failure burn vs 1024, and Spark's consistent
~1060-token reasoning suggests 2048 would let its votes succeed
instead of failing. Also open: the debate length failure at 4096
(seat 5, 4,227 out) repeats the game 002 debate pattern.

## Balance

- Wolves 3, Villagers 1 after 4 games. That is game 4 of 5 for
  the spec's balance check (stop and retune if either side wins
  over 70 percent in the first 5). 75 percent Wolves so far, but
  n=4, and this game was a clean Villager win: an open Seer claim
  believed, a Wolf lynched day 1, and a second Wolf caught by
  day 1 reasoning after the Seer died. No engine bug.
- Seer accuracy: game 004 adds 2/2 (Not Wolf on a Villager,
  Wolf on a Wolf). Running total 7/7 correct checks across 4
  games. The Seer claim was believed and acted on in games 002
  and 004; in games 001 and 003 the Seer died before or without
  sharing (game 001 Seer lynched day 1, game 003 Seer killed
  night 1).
- No isolation leak observed in the transcript.

## Not done

- Game 005 follows in the same task, then the leaderboard.
  No GitHub push, no aggregator, leaderboard, site data, or demo
  yet.
