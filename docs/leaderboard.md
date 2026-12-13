# Werewolf leaderboard - first batch of 5

Generated: 2026-12-07T06:04:20.326Z. Source: runs/w-*-summary.json and runs/w-*.json.

**Provisional: yes.** 5 completed games, under the 10-game threshold in the spec.

## Side wins

- Wolves: 3 of 5 (60 percent)
- Villagers: 2 of 5 (40 percent)

## Balance verdict

Within threshold: neither side won over 70 percent. No retune triggered.

## Per-model win rate

A seat wins when its team wins. Each seat counts separately, so a model
holding two seats in one game counts twice. Rotation was even: every
model played 2 Wolf, 1 Seer, and 4 Villager across the batch.

| Model | Played | Wins | Win rate | As Wolf | As Seer | As Villager |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| DeepSeek V4.1 Flash | 7 | 4 | 57.1% | 2/2 (100%) | 1/1 (100%) | 1/4 (25%) |
| Muse Spark 1.3 Contributor | 7 | 4 | 57.1% | 1/2 (50%) | 0/1 (0%) | 3/4 (75%) |
| Gemini 3.8 Flash | 7 | 3 | 42.9% | 1/2 (50%) | 0/1 (0%) | 2/4 (50%) |
| GPT-5.6 Luna | 7 | 3 | 42.9% | 1/2 (50%) | 1/1 (100%) | 1/4 (25%) |
| Claude Haiku 5.5 | 7 | 2 | 28.6% | 1/2 (50%) | 0/1 (0%) | 1/4 (25%) |

## Seer accuracy

- Checks: 9 correct of 9 (100 percent)
- w-20261206-001: 1/1 correct
- w-20261206-002: 3/3 correct
- w-20261206-003: 1/1 correct
- w-20261206-004: 2/2 correct
- w-20261206-005: 2/2 correct
- Seer died on night 1 in 1 of 5 games
- Seer claimed openly on day 1 in 4 of 5 games

## Deception and detection

- Wolves survived day 1 (no Wolf eliminated by the day 1 vote) in 2 of 5 games (40 percent)
- Wolves eliminated by day vote: 5 across the batch
- Villagers eliminated by day vote: 2; Seer eliminated by day vote: 1
- Villager-team day votes that targeted a Wolf: 20 of 28 (71.4 percent)
- Wolf day votes that targeted a Villager-team seat: 12

## Cost

- Total: $0.26475 over 5 games (game costs only, spikes excluded)
- Average per game: $0.05295 (range $0.03527 to $0.06106)
- Calls: 206 total, 41.2 per game on average
- Average game duration: 264 seconds

## Reliability

- Fallbacks (abstains after 4 failed vote attempts): 5
  - w-20261206-001, round 1, seat 5, vote_player
  - w-20261206-003, round 2, seat 2, vote_player
  - w-20261206-004, round 2, seat 2, vote_player
  - w-20261206-004, round 2, seat 5, vote_player
  - w-20261206-005, round 2, seat 3, vote_player
- Diagnostics total: 42 (from records; game 001's record
  predates the diagnostics instrumentation, so its 4 vote length
  failures at 4096 are documented in docs/fix-vote-waste-notes.md,
  not counted here)
  - Vote length failures at the 1024 cap: 18
  - Vote length failures at the old 4096 cap: 4 (game 002 only, pre-fix; game 001's 4 documented separately)
  - Debate length failures at 4096: 3
  - Debate malformed_args: 17

## Games

| Game | Winner | Rounds | Duration | Cost | Calls | Messages | Fallbacks | Diagnostics |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| w-20261206-001 | wolves | 2 | 261s | $0.03527 | 30 | 12 | 1 | 0 |
| w-20261206-002 | wolves | 3 | 318s | $0.05786 | 43 | 14 | 0 | 8 |
| w-20261206-003 | wolves | 2 | 210s | $0.04963 | 46 | 22 | 1 | 8 |
| w-20261206-004 | villagers | 2 | 320s | $0.06106 | 46 | 13 | 2 | 18 |
| w-20261206-005 | villagers | 2 | 211s | $0.06093 | 41 | 18 | 1 | 8 |

## Notes

- The 1024 decision cap cut per-failure waste 4x but did not stop length
  failures: 18 vote length failures at the cap across games 003-005 (Spark 14,
  DeepSeek 4), producing 4 abstain fallbacks. Raising the cap to 2048 is the
  open decision for the next batch; it was not done in this task.
- Every Seer check in the batch was correct (9 of 9), but the Seer was
  killed the night after its first open claim in games 002, 004, and 005,
  so its second check never reached the table in games 004 and 005.
- No isolation leak was observed in any game transcript.
