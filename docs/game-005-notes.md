# Game 005 notes - fifth live game

Date: Dec 6, 2026 (run Dec 7, 2026 05:53-05:57 UTC).
Game id: w-20261206-005. Record: runs/w-20261206-005.json.
Summary: runs/w-20261206-005-summary.json.
Status: Completed, Villagers won. Local only, no GitHub push, no batch.

## Assignment (rotated from game 004)

Game 004 was: 0 DeepSeek Seer, 1 Gemini Villager, 2 Spark Wolf,
3 Haiku Villager, 4 Gemini Villager, 5 Spark Villager, 6 Luna Wolf.
Game 005 moves Wolf seats to 1 and 4 and the Seer seat to 6, and
gives the Wolf seats to Gemini and Haiku and the Seer seat to Luna:

- 0 Muse Spark 1.3 Contributor, Villager
- 1 Gemini 3.8 Flash, Wolf
- 2 Muse Spark 1.3 Contributor, Villager
- 3 DeepSeek V4.1 Flash, Villager
- 4 Claude Haiku 5.5, Wolf
- 5 GPT-5.6 Luna, Villager
- 6 GPT-5.6 Luna, Seer

No model repeats the same role in the same seat as game 004. This
completes the even rotation: every model played 2 Wolf, 1 Seer, and
4 Villager across the 5-game batch, 7 seats each. Budgets unchanged:
2500 tokens per seat per day debate, 1000 per Wolf per night chat,
decision acts capped at 1,024. Hard fuse $2.00.

## Result

- Winner: Villagers, in 2 rounds, 3 minutes 31 seconds (210,636 ms).
  Second straight Villager win; batch ends Wolves 3, Villagers 2.
- Night 1: Wolves (seats 1 and 4) kill seat 2, a Villager. Seer
  (Luna, seat 6) checks seat 3: Not Wolf.
- Day 1: Seer claims openly with the innocent check, no
  counter-claim, and the table treats seats 6 and 3 as confirmed.
  Seat 4 (Haiku Wolf) stays silent through the whole day; votes
  0, 1, 5, 6 eliminate seat 4, a Wolf. Seat 1, the other Wolf,
  votes for its own partner (bussing). Seat 3 votes seat 1.
- Night 2: Lone Wolf (seat 1) kills seat 6, the Seer. The Seer's
  round 2 check (seat 1: Wolf) died with it, never shared, same
  as game 004.
- Day 2: Seats 0 and 5 reason it out anyway: seat 1's day 1
  partner-defense is not credible, and 1 was already suspected
  before seat 4 flipped. Votes 0 and 5 eliminate seat 1, a Wolf.
  Seat 3 fails to vote (see Diagnostics) and abstains. Seat 1
  votes seat 0. All Wolves dead, Villagers win.
- Messages: 18 total (3 Wolf night chat, 15 public debate).
- Fallbacks: 1 (seat 3, round 2 vote, abstain after 4 failed attempts).

## Cost

- Game total: $0.06093 over 41 calls, 54,777 input / 31,590 output
  tokens. Under the $2.00 fuse. Spike $0.00043, combined $0.06136.
- Projection check: $0.05 to $0.20 per game HELD. Five-game range:
  $0.035 to $0.061.
- Call count projection (15 to 25) missed every game: 41 calls.

Per seat:

| Seat | Model | Role | Calls | In | Out | Cost |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | Spark | Villager | 5 | 8,000 | 4,250 | $0.00143 |
| 1 | Gemini | Wolf | 10 | 8,535 | 7,959 | $0.03625 |
| 2 | Spark | Villager | 0 | 0 | 0 | $0.00000 |
| 3 | DeepSeek | Villager | 9 | 14,804 | 15,675 | $0.01603 |
| 4 | Haiku | Wolf | 5 | 9,272 | 2,076 | $0.00197 |
| 5 | Luna | Villager | 7 | 10,161 | 1,063 | $0.00369 |
| 6 | Luna | Seer | 5 | 4,005 | 567 | $0.00156 |

- Gemini (seat 1, Wolf) was the most expensive seat ($0.03625,
  over half the game) on 10 calls at $4.12 per 1M output tokens.
- Spark seat 2 had 0 calls: killed night 1 before debating.
- Key after the run: check key-info for the exact figure; about
  $11.34 remaining of the $40 limit.

## Diagnostics - DeepSeek length failures return, at exactly 1024

Game 005 record, 8 diagnostics:

- Seat 3 (DeepSeek Villager), round 2 vote: 4 failed attempts,
  each outcome no_tool_call, finishReason length, outputTokens
  exactly 1024, all four. Abstain fallback. This is the first
  DeepSeek vote length failure since the 1024 cap landed: games
  003 and 004 had zero DeepSeek vote failures, only Spark. The
  cap does not fix DeepSeek either; it bounds the waste to 4,096
  output tokens per voter per day (about $0.0008 at DeepSeek
  prices) instead of 16,384.
- Spark had zero vote length failures this game, after 4 in game
  003 and 10 in game 004. The failure is model-and-day dependent,
  not a stable property of one model.
- 4 debate malformed_args diagnostics (Haiku seat 4 x2, DeepSeek
  seat 3 x2). All retried successfully; no debate message lost.
- No debate length failures this game.

Batch diagnostic totals (games 001-005, from the records):
game 001: 4 vote failures (DeepSeek, pre-fix, at 4096) + 1
fallback. Game 002: 8 diagnostics (4 vote length at 4096, 2
debate length at 4096, 2 debate malformed_args). Game 003: 8
(4 vote length at 1024, Spark; 4 debate malformed_args).
Game 004: 18 (10 vote length at 1024, Spark; 1 debate length
at 4096; 7 debate malformed_args). Game 005: 8 (4 vote length
at 1024, DeepSeek; 4 debate malformed_args). The 1024 cap cut
per-failure waste 4x but did not stop length failures: 18 vote
length failures at the cap across games 003-005, split Spark 14,
DeepSeek 4, and 4 abstain fallbacks resulted.

## Balance

- Batch final: Wolves 3, Villagers 2. Wolves 60 percent, under
  the spec's 70 percent stop-and-retune threshold. No retune
  triggered. The first three games went to the Wolves, the last
  two to the Villagers, and the Villager wins were clean: open
  Seer claims believed in games 004 and 005, a Wolf lynched day
  1 in both, and the second Wolf caught by day 1 reasoning.
- Seer accuracy: game 005 adds 2/2 (Not Wolf on a Villager,
  Wolf on a Wolf). Batch total 9/9 correct checks. But the
  Seer's round 2 guilty check died with the Seer in both games
  004 and 005: the Seer is killed the night after its first
  claim in every game where it claims (002, 004, 005), and its
  second check never reaches the table. That is a game-design
  observation, not a bug: claiming paints a target, and the
  Wolves correctly shoot the claimed Seer.
- No isolation leak observed in the transcript.

## Not done

- No GitHub push. Leaderboard follows in the same task.
