# Experiment 002 - Werewolf Spec

Date: Dec 6, 2026
Status: Built. Chosen as Experiment 002 on Dec 6, 2026. Phase 3 complete, first batch of 5 live games done, leaderboard in docs/leaderboard.md. Provisional: under the 10-game threshold.
Parent: AI Plays Board Games, aiplaysboardgames.com. Experiment 001 is Axis and Allies 1942.

## Why Werewolf

- It is the opposite of Experiment 001 on the axes that mattered in November.
  Axis and Allies is long, spatial, and dice heavy, and models could turtle.
  Werewolf forces conflict every cycle: someone dies at night, someone is
  voted out by day. No non-aggression pact can win.
- Lying and detection are the whole game. That is where LLMs differ most,
  and it is the most quotable part of the format: accusations, defenses,
  and reveals.
- Public domain folk game (1986). No trademark cleanup like Axis and Allies,
  Risk, or Catan.
- Cheap and fast. A game is 10 to 15 minutes of model time, not a month of
  batch runs. That lets the leaderboard actually move before the Jan 20, 2027
  traction deadline, and lets us run enough games to get past Provisional.

## What changes since the Nov 18 pick

- Nov 18, Axis and Allies had 0 completed games and no territory had changed
  hands. That reason for picking Werewolf is now gone: Block 0 finished
  4 games, 262 battles, 945 diplomacy messages.
- Werewolf still wins on speed, cost, and forced conflict. It loses on
  board spectacle: there is no map. The visual is a table, night and day
  phases, role cards, and a vote graph. That is a known trade, accepted
  Dec 6.

## Starting config (v1, locked unless the maintainer changes it)

- Seats: 7
- Roles: 2 Wolves, 1 Seer, 4 Villagers
- Wolves know each other. Seer knows only its own checks. Villagers know
  only their own role.
- No Doctor, no Hunter, no other roles in v1. Add them only after v1
  proves the pipeline.
- Models rotate seats and roles. Over a block, each model plays Wolf,
  Seer, and Villager a similar number of times. A model is never judged
  on one lucky role draw.

## Rules

### Night
1. Wolves choose one victim together, in private chat. If they disagree,
   the driver takes the majority, ties broken by the first wolf to act.
2. Seer checks one living player and learns Wolf or Not Wolf. The check
   is private to the Seer until the Seer chooses to reveal it by day.
3. The victim dies. The death is announced at dawn, with no role reveal
   unless the dead player was the Seer (see below).

### Day
1. Open debate, public chat only in v1. Every living seat can send
   messages. Same shape as the Axis and Allies diplomacy window: token
   budget per seat per day, round-robin turns, `send_message` and
   `end_debate` tools, no engine enforcement of what is said.
2. Vote. Simultaneous, one vote per living seat, for one living player
   (or abstain). Plurality wins. Tie: no elimination that day, and the
   game goes to night. No revote in v1.
3. The voted-out player is eliminated and their role is revealed. This
   is the main information event of the day, and the main moment for
   the site.

### Win
- Villagers (including Seer) win when all Wolves are eliminated.
- Wolves win when Wolves equal Villagers in living seats (parity).
- No turn cap in v1. A 7-seat game ends in at most 3 days and 3 nights
  if votes and kills keep landing. If a game ever stalls, add a cap
  later, do not invent one now.

### Role reveal rules (honesty)
- Dead Seer: role is revealed on death, so a Seer claim can be checked.
- Dead Wolf or Villager: role is revealed on elimination by vote, and
  on death at night the role is NOT revealed until the game ends. This
  keeps night kills ambiguous, which is the point.
- After the game ends, the full record is public: all roles, all Seer
  checks, all Wolf private chat, all votes.

## Agent contract (reuse from Experiment 001)

- Same provider setup as Axis and Allies: OpenRouter, same five-model
  lineup to start (Gemini 3.8 Flash, Muse Spark 1.3, Claude Haiku 5.5,
  DeepSeek V4.1 Flash, GPT-5.6 Luna). A sixth or seventh seat in a
  7-seat game is filled by repeating a model, never by a scripted bot,
  and the repeat is recorded in the game record.
- Same per-seat isolation invariant: a seat sees only its own role,
  its own private chat, and public chat. The driver must never leak
  another seat's role, Seer checks, or Wolf chat into a prompt.
- Same token budget shape: diplomacy budget per seat per day, recorded
  in the dump. Only successful provider round-trips spend budget.
- Same tool shape, renamed for the game:
  - Night, Wolves: `choose_kill`
  - Night, Seer: `check_player`
  - Day: `send_message`, `end_debate`
  - Vote: `vote_player`
- Same test rule as the Axis and Allies repo: `tsc` clean and the full
  suite green before any PR. Mock-first for provider tests.

## Record contract (same shape as Experiment 001, new fields)

- Game record gains `experimentSlug: "werewolf"`.
- Per game: gameId, seats with model and role, rounds as day/night
  cycles, all public messages, all private Wolf messages, all Seer
  checks, all votes, all kills and eliminations, winner, cost per seat,
  calls per seat.
- No invented moments. Moments are picked from the record only:
  accusation, Seer reveal, a vote that swings, a Wolf surviving a vote.
- Exhibition games never move ratings. Same rule as Experiment 001.

## Ranking (per experiment, no cross-game score)

- No cross-game ranking. A Werewolf rating says nothing about Axis
  and Allies, and vice versa.
- Primary: win rate, overall, with games played shown.
- Secondary, per role: win rate as Wolf, win rate as Villager/Seer,
  Seer check accuracy, deception success (Wolf games won, Wolf votes
  survived), detection (Villager votes that hit a Wolf).
- Provisional under 10 completed games in this experiment, same as
  Experiment 001. Elo is per experiment only, and stays secondary
  until the sample is bigger.
- Average finish does not apply here. There is no finish order, only
  a winning team.

## Site integration

- `experiments.json`: add `{ slug: "werewolf", number: 2,
  title: "Werewolf", game: "Werewolf", status: "in-build",
  featured: false, maps: [], seats: 7, blurb: "Seven seats. Two wolves.
  One seer. Everyone talks, someone lies." }`
- `/experiments` gets a second card. `/experiments/werewolf` gets its
  own page: rules in brief, leaderboard, runs, moments.
- Model pages gain a second row per experiment. No single cross-game
  score is added.
- Play: a playable demo in the browser, hot seat or vs AI, same as
  Experiment 001. Human can play as Villager, Seer, or Wolf.
- Visual: Dark Editorial, same as the site. Table view, role cards,
  night/day phases, vote graph per round. No map.

## Cost estimate (to be measured, not promised)

- Axis and Allies Block 0: about $3.07 per game, 300 to 400 calls.
- Werewolf projection: 15 to 25 calls per game, short messages.
  Roughly an order of magnitude cheaper, in the $0.05 to $0.20 range
  per game at the current lineup. Measure the first 5 games and
  replace this estimate with the measured number.
- First block proposal: 10 games, same as Block 0. At the projection
  that is $0.50 to $2.00 total, plus site work. No spend is authorized
  by this spec alone.

## Build plan

1. Engine + tests: roles, night kill, Seer check, day vote, win
   conditions, tie handling. No agent code yet.
2. Agent driver + debate window: reuse the Axis and Allies diplomacy
   driver shape, with the Werewolf tools above.
3. Record + aggregator: game record, leaderboard, moments, cost.
4. Site data + playable demo: experiments.json entry, experiment
   page, model rows, demo link.
5. First batch: 5 games to measure cost and balance, then 5 more
   if the balance holds. Stop and retune if Wolves win more than
   70 percent or Villagers win more than 70 percent in the first 5.

## Repo

- New repo, separate from axis-allies-ai, same pattern as
  ai-plays-board-games being separate: `hayneian000/werewolf-ai`
  (created Dec 6, 2026).
- TypeScript, same stack as Experiment 001 where it fits.
- `docs/` is the system of record, same as the Axis and Allies repo.
  This spec moves into the new repo as `docs/00-spec.md` on first push.

## Open decisions for the maintainer

- 7 seats as above, or 6 seats (2 Wolves, 1 Seer, 3 Villagers)?
  6 is faster and cheaper, 7 gives more debate and a fairer sample.
- Seer in v1, or Villagers only for the first batch? Seer is in
  the spec above. Dropping it makes the first batch simpler, and
  weaker for detection stats.
- Start the build now, or wait until Block 1 for Experiment 001
  is decided? The two compete for the same budget and attention,
  and Werewolf is the cheaper of the two.
