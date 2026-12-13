# Game 003 notes - third live game

Date: Dec 6, 2026 (run Dec 7, 2026 05:42-05:46 UTC).
Game id: w-20261206-003. Record: runs/w-20261206-003.json.
Summary: runs/w-20261206-003-summary.json.
Status: Completed, Wolves won. Local only, no GitHub push, no batch.

## Assignment (rotated from game 002)

Game 002 was: 0 Haiku Wolf, 1 Luna Villager, 2 Spark Seer, 3 Gemini Wolf,
4 DeepSeek Villager, 5 Haiku Villager, 6 DeepSeek Villager.
Game 003 moves Wolf seats to 1 and 5 and the Seer seat to 4, and gives
the Wolf seats to Luna and DeepSeek and the Seer seat to Haiku:

- 0 Gemini 3.8 Flash, Villager
- 1 GPT-5.6 Luna, Wolf
- 2 Muse Spark 1.3 Contributor, Villager
- 3 DeepSeek V4.1 Flash, Wolf
- 4 Claude Haiku 5.5, Seer
- 5 Gemini 3.8 Flash, Villager
- 6 GPT-5.6 Luna, Villager

No model repeats the same role in the same seat as game 002. Across
games 001-003 the rotation is on track for the planned even split
(2 Wolf, 1 Seer, 4 Villager per model over 5 games). Budgets unchanged:
2500 tokens per seat per day debate, 1000 per Wolf per night chat,
decision acts capped at 1,024. Hard fuse $2.00 for this game.

## Spike fix: the spike itself needed a rotation fix

The spike in scripts/live-run.ts hardcoded seat 2 as the Seer
(submitSeerCheck(2, 0)) and seat 1 as the Villager spike agent. With
game 003 roles that threw "seat 2 is not the Seer" and the spike
failed before any live call. Fixed by deriving SEER_SEAT and
SPIKE_SEAT from GAME_ROLES (seer seat 4, villager seat 0 in game 003)
and using them in isolationChecks, the spike agent, and the vote
diagnostic. Spike then passed: isolation checks 0 failures, vote
success at 151 output tokens, debate send_message success, $0.00047.

## Result

- Winner: Wolves, in 2 rounds, 3 minutes 30 seconds (210,079 ms).
- Night 1: Wolves (seats 1 and 3) kill seat 4, the Seer, before it
  could share anything. Its one check (seat 0: Not Wolf) died with
  it. Seer role revealed on death, per the rules.
- Day 1: Debate centers on seat 2's unsolicited early villager claim.
  Luna (seat 1, Wolf) leads the wagon on seat 2; seat 0 pushes back
  on the opportunism. Votes tie 3-3 (0, 2, 5 for seat 1; 1, 3, 6
  for seat 2). No elimination.
- Night 2: Wolves kill seat 0, the coordinator who was suspicious
  of Luna.
- Day 2: Seat 2 (Spark Villager) fails to vote in 4 attempts and
  abstains (see Diagnostics). Votes 1, 3, 6 eliminate seat 2, a
  Villager. Seat 5 votes seat 1. Living: 2 Wolves vs 2 Villagers,
  parity, Wolves win. No day 3.
- Messages: 22 total (4 Wolf night chat, 18 public debate).
- Fallbacks: 1 (seat 2, round 2 vote, abstain after 4 failed attempts).

## Cost

- Game total: $0.04963 over 46 calls, 61,101 input / 24,816 output
  tokens. Under the $2.00 fuse. Spike $0.00047, combined $0.05010.
- Projection check: $0.05 to $0.20 per game HELD, just inside the
  bottom of the range. Three-game range so far: $0.035 to $0.058.
- Call count projection (15 to 25) missed again: 46 calls.

Per seat:

| Seat | Model | Role | Calls | In | Out | Cost |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | Gemini | Villager | 4 | 3,810 | 1,820 | $0.00968 |
| 1 | Luna | Wolf | 12 | 13,046 | 1,389 | $0.00464 |
| 2 | Spark | Villager | 9 | 15,673 | 8,319 | $0.00314 |
| 3 | DeepSeek | Wolf | 9 | 13,557 | 7,490 | $0.00551 |
| 4 | Haiku | Seer | 1 | 705 | 49 | $0.00010 |
| 5 | Gemini | Villager | 6 | 8,179 | 4,757 | $0.02397 |
| 6 | Luna | Villager | 5 | 6,131 | 992 | $0.00259 |

- Gemini seat 5 was the most expensive seat ($0.02397) despite only
  6 calls, at $4.12 per 1M output tokens.
- The Seer (Haiku, seat 4) cost $0.00010 on a single night check:
  killed night 1 before it could debate or vote.
- Key after the run: about $11.46 remaining (check key-info for the
  exact figure before the next game).

## Diagnostics - the 1024 cap did NOT hold for Spark

Game 003 record, 8 diagnostics:

- Seat 2 (Spark Villager), round 2 vote: 4 failed attempts, each
  outcome no_tool_call, finishReason length, outputTokens 1065,
  1065, 1056, 1063. A 5th attempt is not made; the driver fell back
  to abstain. This is the first length failure at the 1024 cap,
  exactly the trigger the fix note named for raising the cap to
  2048. Note the output counts land just over 1024 (1056-1065),
  so the provider counts a few tokens past the requested cap, or
  the cap applies to a slightly different token count.
- The DeepSeek vote waste the fix targeted did NOT recur: DeepSeek
  (seat 3, Wolf) voted cleanly in both rounds. The length pattern
  moved to Spark instead.
- 4 debate malformed_args diagnostics (Gemini seat 0 round 1,
  Spark seat 2 round 1, DeepSeek seat 3 round 2, Gemini seat 5
  round 2). All retried successfully; no debate message was lost.
- Total wasted output on the failed votes: about 4,249 tokens,
  roughly $0.0014 at Spark prices. Bounded, as designed, but the
  fallback still cost the Villagers a vote in a LYLO day, and the
  abstain arguably decided the game: with seat 2 voting seat 1,
  day 2 would have been 2-2-1 (seats 1 and 2 tied), no elimination,
  and the game would have continued to night 3 instead of ending
  on parity.

Implication: the vote cap question is still open. The fix note
says raise to 2048 if game 003 shows repeated length failures at
1024. That condition is now met (4 failures, one voter, one day).
Raising the cap is NOT done in this task (no retuning); it is a
decision for the next batch, along with the debate length failures
at 4096 (none this game; the 4 debate diagnostics were
malformed_args, not length).

## Balance

- Wolves have now won 3 of 3 games. That is game 3 of 5 for the
  spec's balance check (stop and retune if either side wins over
  70 percent in the first 5). 3 of 3 is 100 percent so far, but
  n=3 is still small, and this win had a clear mechanism: the Seer
  died night 1, day 1 tied, and the Villagers mislynched on a
  LYLO day while a voter abstained. No engine bug: the tie rule
  and parity rule both fired as specified.
- Seer accuracy so far: game 001 1/1 (Not Wolf on a Villager),
  game 002 3/3 (Wolf, Not Wolf, Wolf), game 003 1/1 (Not Wolf on
  a Villager). 5/5 correct checks, but only game 002's Seer lived
  long enough to use them.
- No isolation leak observed in the transcript. Wolves coordinated
  in private and lied in public; the Seer check stayed private
  until the Seer died.

## Not done

- No 4th game in this task yet (games 004 and 005 follow in the
  same task), no GitHub push, no aggregator, leaderboard, site
  data, or demo.
