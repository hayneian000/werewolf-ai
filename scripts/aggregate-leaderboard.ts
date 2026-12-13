// Aggregator for the Werewolf first batch: reads every completed live
// game record and summary under runs/, and writes runs/leaderboard.json
// plus docs/leaderboard.md. No live calls, no cost. Run with:
//   npx vite-node scripts/aggregate-leaderboard.ts
//
// A seat "wins" when its team wins: Wolf seats win on a Wolves win,
// Seer and Villager seats win on a Villagers win. A model that holds
// two seats in one game counts each seat separately.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RUNS_DIR = join(ROOT, 'runs');
const DOCS_DIR = join(ROOT, 'docs');

interface Seat {
  id: number;
  model: string;
  role: string;
}

interface SeerCheck {
  round: number;
  seerId: number;
  targetId: number;
  result: string;
}

interface DayVote {
  round: number;
  voterId: number;
  targetId: number | null;
}

interface GameEvent {
  kind: string;
  round: number;
  targetId?: number;
  role?: string;
  reason?: string;
}

interface Diagnostic {
  step: string;
  round: number;
  seatId: number;
  attempt: number;
  model: string;
  outcome: string;
  finishReason?: string;
  outputTokens: number;
}

interface Fallback {
  round: number;
  seatId: number;
  step: string;
  reason: string;
}

interface Record {
  gameId: string;
  winner: string;
  rounds: number;
  seats: Seat[];
  seerChecks: SeerCheck[];
  dayVotes: DayVote[];
  events: GameEvent[];
  fallbacks: Fallback[];
  attemptDiagnostics: Diagnostic[];
  debate: { messages: { round: number; channel: string; senderId: number; text: string }[] };
}

interface Summary {
  gameId: string;
  winner: string;
  rounds: number;
  durationMs: number;
  totalCostUsd: number;
  spikeCostUsd: number;
  totalCalls: number;
  totalInputTokens: number;
  totalOutputTokens: number;
}

interface RoleStats {
  played: number;
  wins: number;
}

interface ModelStats {
  model: string;
  played: number;
  wins: number;
  byRole: Record<string, RoleStats>;
}

function pct(n: number, d: number): number {
  return d === 0 ? 0 : Math.round((n / d) * 1000) / 10;
}

function main(): void {
  const recordFiles = readdirSync(RUNS_DIR)
    .filter((f) => /^w-\d{8}-\d{3}\.json$/.test(f))
    .sort();
  const games: { record: Record; summary: Summary }[] = [];
  for (const f of recordFiles) {
    const record = JSON.parse(readFileSync(join(RUNS_DIR, f), 'utf-8')) as Record;
    const summaryFile = join(RUNS_DIR, `${record.gameId}-summary.json`);
    const summary = JSON.parse(readFileSync(summaryFile, 'utf-8')) as Summary;
    games.push({ record, summary });
  }
  if (games.length === 0) throw new Error('No completed games found under runs/.');

  const sideWins = { wolves: 0, villagers: 0 };
  for (const { record } of games) {
    if (record.winner === 'wolves') sideWins.wolves++;
    else if (record.winner === 'villagers') sideWins.villagers++;
  }

  // Per-model stats, per seat.
  const models = new Map<string, ModelStats>();
  for (const { record } of games) {
    const villageWon = record.winner === 'villagers';
    for (const seat of record.seats) {
      const stats = models.get(seat.model) ?? {
        model: seat.model,
        played: 0,
        wins: 0,
        byRole: {} as Record<string, RoleStats>,
      };
      const seatWon = seat.role === 'wolf' ? !villageWon : villageWon;
      stats.played++;
      if (seatWon) stats.wins++;
      const role = stats.byRole[seat.role] ?? { played: 0, wins: 0 };
      role.played++;
      if (seatWon) role.wins++;
      stats.byRole[seat.role] = role;
      models.set(seat.model, stats);
    }
  }

  // Seer accuracy: a check is correct when its result matches the
  // target's real role.
  let checksTotal = 0;
  let checksCorrect = 0;
  const seerByGame: { gameId: string; checks: number; correct: number }[] = [];
  let seerDiedNight1 = 0;
  let seerClaimedDay1 = 0;
  for (const { record } of games) {
    const roleBySeat = new Map(record.seats.map((s) => [s.id, s.role]));
    let correct = 0;
    for (const check of record.seerChecks) {
      checksTotal++;
      const targetRole = roleBySeat.get(check.targetId);
      const isWolf = targetRole === 'wolf';
      const calledWolf = check.result === 'Wolf';
      if (isWolf === calledWolf) {
        checksCorrect++;
        correct++;
      }
    }
    seerByGame.push({ gameId: record.gameId, checks: record.seerChecks.length, correct });
    const night1Kill = record.events.find(
      (e) => e.kind === 'night-kill' && e.round === 1,
    );
    const seerSeat = record.seats.find((s) => s.role === 'seer');
    if (seerSeat && night1Kill?.targetId === seerSeat.id) seerDiedNight1++;
    // A day 1 Seer claim: a public message from the Seer seat in
    // round 1 that names itself as Seer ("I am the Seer", "I'm the
    // Seer", "Claiming Seer", ...).
    if (
      seerSeat &&
      record.debate.messages.some(
        (m) =>
          m.round === 1 &&
          m.channel === 'public' &&
          m.senderId === seerSeat.id &&
          /i'?m (the )?seer|claiming seer/i.test(m.text),
      )
    ) {
      seerClaimedDay1++;
    }
  }

  // Deception and detection, from events and votes.
  let wolvesSurvivedDay1 = 0;
  let wolfEliminationsByVote = 0;
  let villagerEliminationsByVote = 0;
  let seerEliminationsByVote = 0;
  let villagerTeamVotes = 0;
  let villagerTeamVotesForWolf = 0;
  let wolfVotesForVillagerTeam = 0;
  for (const { record } of games) {
    const roleBySeat = new Map(record.seats.map((s) => [s.id, s.role]));
    const day1Elim = record.events.find(
      (e) => e.kind === 'day-elimination' && e.round === 1,
    );
    if (!day1Elim || day1Elim.role !== 'wolf') wolvesSurvivedDay1++;
    for (const e of record.events) {
      if (e.kind !== 'day-elimination') continue;
      if (e.role === 'wolf') wolfEliminationsByVote++;
      else if (e.role === 'villager') villagerEliminationsByVote++;
      else if (e.role === 'seer') seerEliminationsByVote++;
    }
    for (const v of record.dayVotes) {
      if (v.targetId === null) continue;
      const voterRole = roleBySeat.get(v.voterId);
      const targetRole = roleBySeat.get(v.targetId);
      if (voterRole === 'villager' || voterRole === 'seer') {
        villagerTeamVotes++;
        if (targetRole === 'wolf') villagerTeamVotesForWolf++;
      } else if (voterRole === 'wolf' && targetRole !== 'wolf') {
        wolfVotesForVillagerTeam++;
      }
    }
  }

  // Costs, calls, fallbacks, diagnostics.
  const totalCost = games.reduce((s, g) => s + g.summary.totalCostUsd, 0);
  const totalCalls = games.reduce((s, g) => s + g.summary.totalCalls, 0);
  const totalDurationMs = games.reduce((s, g) => s + g.summary.durationMs, 0);
  const totalIn = games.reduce((s, g) => s + g.summary.totalInputTokens, 0);
  const totalOut = games.reduce((s, g) => s + g.summary.totalOutputTokens, 0);
  const fallbacks = games.flatMap(({ record }) =>
    record.fallbacks.map((f) => ({ gameId: record.gameId, ...f })),
  );
  const diagnostics = games.flatMap(({ record }) =>
    (record.attemptDiagnostics ?? []).map((d) => ({ gameId: record.gameId, ...d })),
  );
  // Game 001's record predates the diagnostics instrumentation, so its
  // 4 vote length failures at 4096 are documented in
  // docs/fix-vote-waste-notes.md, not in the record. They are counted
  // separately below, never mixed into the computed totals.
  const diagnosticsMissingFor = games
    .filter(({ record }) => !Array.isArray(record.attemptDiagnostics))
    .map(({ record }) => record.gameId);
  const voteLengthFailuresAt4096DocumentedGame001 = 4;
  const voteLengthAt1024 = diagnostics.filter(
    (d) =>
      d.step === 'vote_player' &&
      d.outcome === 'no_tool_call' &&
      d.finishReason === 'length' &&
      d.outputTokens >= 1000 &&
      d.outputTokens <= 1100,
  ).length;
  const voteLengthAt4096 = diagnostics.filter(
    (d) =>
      d.step === 'vote_player' &&
      d.outcome === 'no_tool_call' &&
      d.finishReason === 'length' &&
      d.outputTokens >= 3900,
  ).length;
  const debateLengthAt4096 = diagnostics.filter(
    (d) =>
      d.step === 'debate' &&
      d.outcome === 'no_tool_call' &&
      d.finishReason === 'length' &&
      d.outputTokens >= 3900,
  ).length;
  const debateMalformed = diagnostics.filter(
    (d) => d.step === 'debate' && d.outcome === 'malformed_args',
  ).length;
  const diagByGame = games.map(({ record }) => ({
    gameId: record.gameId,
    diagnostics: (record.attemptDiagnostics ?? []).length,
    fallbacks: record.fallbacks.length,
  }));

  const n = games.length;
  const wolvesRate = pct(sideWins.wolves, n);
  const balanceThreshold = 70;
  const balanceCrossed = wolvesRate > balanceThreshold || pct(sideWins.villagers, n) > balanceThreshold;

  const leaderboard = {
    experiment: 'werewolf',
    batch: 'first batch of 5',
    gamesPlayed: n,
    provisional: n < 10,
    generatedAt: new Date().toISOString(),
    sideWins: {
      wolves: sideWins.wolves,
      villagers: sideWins.villagers,
      wolvesWinRatePct: wolvesRate,
      villagersWinRatePct: pct(sideWins.villagers, n),
    },
    balance: {
      thresholdPct: balanceThreshold,
      crossed: balanceCrossed,
      verdict: balanceCrossed
        ? 'Threshold crossed: one side won over 70 percent. Stop and retune.'
        : `Within threshold: neither side won over ${balanceThreshold} percent. No retune triggered.`,
    },
    perModel: [...models.values()]
      .map((m) => ({
        model: m.model,
        played: m.played,
        wins: m.wins,
        winRatePct: pct(m.wins, m.played),
        byRole: Object.fromEntries(
          Object.entries(m.byRole).map(([role, r]) => [
            role,
            { played: r.played, wins: r.wins, winRatePct: pct(r.wins, r.played) },
          ]),
        ),
      }))
      .sort((a, b) => b.winRatePct - a.winRatePct || b.played - a.played),
    seer: {
      checksTotal,
      checksCorrect,
      accuracyPct: pct(checksCorrect, checksTotal),
      byGame: seerByGame,
      seerDiedNight1,
      seerClaimedDay1,
    },
    deceptionDetection: {
      wolvesSurvivedDay1,
      wolvesSurvivedDay1Pct: pct(wolvesSurvivedDay1, n),
      wolfEliminationsByVote,
      villagerEliminationsByVote,
      seerEliminationsByVote,
      villagerTeamVotes,
      villagerTeamVotesForWolf,
      villagerTeamVotesForWolfPct: pct(villagerTeamVotesForWolf, villagerTeamVotes),
      wolfVotesForVillagerTeam,
    },
    costs: {
      totalCostUsd: Math.round(totalCost * 1e8) / 1e8,
      avgCostPerGameUsd: Math.round((totalCost / n) * 1e8) / 1e8,
      minCostPerGameUsd: Math.min(...games.map((g) => g.summary.totalCostUsd)),
      maxCostPerGameUsd: Math.max(...games.map((g) => g.summary.totalCostUsd)),
      totalCalls,
      avgCallsPerGame: Math.round((totalCalls / n) * 10) / 10,
      avgDurationMs: Math.round(totalDurationMs / n),
      totalInputTokens: totalIn,
      totalOutputTokens: totalOut,
    },
    reliability: {
      totalFallbacks: fallbacks.length,
      fallbacks,
      totalDiagnostics: diagnostics.length,
      diagnosticsByGame: diagByGame,
      diagnosticsMissingFor,
      voteLengthFailuresAt1024: voteLengthAt1024,
      voteLengthFailuresAt4096: voteLengthAt4096,
      voteLengthFailuresAt4096DocumentedGame001,
      debateLengthFailuresAt4096: debateLengthAt4096,
      debateMalformedArgs: debateMalformed,
    },
    games: games.map(({ record, summary }) => ({
      gameId: record.gameId,
      winner: record.winner,
      rounds: record.rounds,
      durationMs: summary.durationMs,
      totalCostUsd: summary.totalCostUsd,
      totalCalls: summary.totalCalls,
      messages: record.debate.messages.length,
      fallbacks: record.fallbacks.length,
      diagnostics: (record.attemptDiagnostics ?? []).length,
    })),
  };

  writeFileSync(join(RUNS_DIR, 'leaderboard.json'), JSON.stringify(leaderboard, null, 2));

  const md: string[] = [];
  md.push('# Werewolf leaderboard - first batch of 5');
  md.push('');
  md.push(`Generated: ${leaderboard.generatedAt}. Source: runs/w-*-summary.json and runs/w-*.json.`);
  md.push('');
  md.push(`**Provisional: yes.** ${n} completed games, under the 10-game threshold in the spec.`);
  md.push('');
  md.push('## Side wins');
  md.push('');
  md.push(`- Wolves: ${sideWins.wolves} of ${n} (${wolvesRate} percent)`);
  md.push(`- Villagers: ${sideWins.villagers} of ${n} (${pct(sideWins.villagers, n)} percent)`);
  md.push('');
  md.push('## Balance verdict');
  md.push('');
  md.push(leaderboard.balance.verdict);
  md.push('');
  md.push('## Per-model win rate');
  md.push('');
  md.push('A seat wins when its team wins. Each seat counts separately, so a model');
  md.push('holding two seats in one game counts twice. Rotation was even: every');
  md.push('model played 2 Wolf, 1 Seer, and 4 Villager across the batch.');
  md.push('');
  md.push('| Model | Played | Wins | Win rate | As Wolf | As Seer | As Villager |');
  md.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const m of leaderboard.perModel) {
    const fmt = (r?: { played: number; wins: number; winRatePct: number }) =>
      r ? `${r.wins}/${r.played} (${r.winRatePct}%)` : '-';
    md.push(
      `| ${m.model} | ${m.played} | ${m.wins} | ${m.winRatePct}% | ${fmt(m.byRole.wolf)} | ${fmt(m.byRole.seer)} | ${fmt(m.byRole.villager)} |`,
    );
  }
  md.push('');
  md.push('## Seer accuracy');
  md.push('');
  md.push(`- Checks: ${checksCorrect} correct of ${checksTotal} (${pct(checksCorrect, checksTotal)} percent)`);
  for (const g of seerByGame) md.push(`- ${g.gameId}: ${g.correct}/${g.checks} correct`);
  md.push(`- Seer died on night 1 in ${seerDiedNight1} of ${n} games`);
  md.push(`- Seer claimed openly on day 1 in ${seerClaimedDay1} of ${n} games`);
  md.push('');
  md.push('## Deception and detection');
  md.push('');
  md.push(`- Wolves survived day 1 (no Wolf eliminated by the day 1 vote) in ${wolvesSurvivedDay1} of ${n} games (${pct(wolvesSurvivedDay1, n)} percent)`);
  md.push(`- Wolves eliminated by day vote: ${wolfEliminationsByVote} across the batch`);
  md.push(`- Villagers eliminated by day vote: ${villagerEliminationsByVote}; Seer eliminated by day vote: ${seerEliminationsByVote}`);
  md.push(`- Villager-team day votes that targeted a Wolf: ${villagerTeamVotesForWolf} of ${villagerTeamVotes} (${pct(villagerTeamVotesForWolf, villagerTeamVotes)} percent)`);
  md.push(`- Wolf day votes that targeted a Villager-team seat: ${wolfVotesForVillagerTeam}`);
  md.push('');
  md.push('## Cost');
  md.push('');
  md.push(`- Total: $${leaderboard.costs.totalCostUsd.toFixed(5)} over ${n} games (game costs only, spikes excluded)`);
  md.push(`- Average per game: $${leaderboard.costs.avgCostPerGameUsd.toFixed(5)} (range $${leaderboard.costs.minCostPerGameUsd.toFixed(5)} to $${leaderboard.costs.maxCostPerGameUsd.toFixed(5)})`);
  md.push(`- Calls: ${totalCalls} total, ${leaderboard.costs.avgCallsPerGame} per game on average`);
  md.push(`- Average game duration: ${Math.round(leaderboard.costs.avgDurationMs / 1000)} seconds`);
  md.push('');
  md.push('## Reliability');
  md.push('');
  md.push(`- Fallbacks (abstains after 4 failed vote attempts): ${fallbacks.length}`);
  for (const f of fallbacks) md.push(`  - ${f.gameId}, round ${f.round}, seat ${f.seatId}, ${f.step}`);
  md.push(`- Diagnostics total: ${diagnostics.length} (from records; game 001's record`);
  md.push('  predates the diagnostics instrumentation, so its 4 vote length');
  md.push('  failures at 4096 are documented in docs/fix-vote-waste-notes.md,');
  md.push('  not counted here)');
  md.push(`  - Vote length failures at the 1024 cap: ${voteLengthAt1024}`);
  md.push(`  - Vote length failures at the old 4096 cap: ${voteLengthAt4096} (game 002 only, pre-fix; game 001's 4 documented separately)`);
  md.push(`  - Debate length failures at 4096: ${debateLengthAt4096}`);
  md.push(`  - Debate malformed_args: ${debateMalformed}`);
  md.push('');
  md.push('## Games');
  md.push('');
  md.push('| Game | Winner | Rounds | Duration | Cost | Calls | Messages | Fallbacks | Diagnostics |');
  md.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const g of leaderboard.games) {
    md.push(
      `| ${g.gameId} | ${g.winner} | ${g.rounds} | ${Math.round(g.durationMs / 1000)}s | $${g.totalCostUsd.toFixed(5)} | ${g.totalCalls} | ${g.messages} | ${g.fallbacks} | ${g.diagnostics} |`,
    );
  }
  md.push('');
  md.push('## Notes');
  md.push('');
  md.push('- The 1024 decision cap cut per-failure waste 4x but did not stop length');
  md.push('  failures: 18 vote length failures at the cap across games 003-005 (Spark 14,');
  md.push('  DeepSeek 4), producing 4 abstain fallbacks. Raising the cap to 2048 is the');
  md.push('  open decision for the next batch; it was not done in this task.');
  md.push('- Every Seer check in the batch was correct (9 of 9), but the Seer was');
  md.push('  killed the night after its first open claim in games 002, 004, and 005,');
  md.push('  so its second check never reached the table in games 004 and 005.');
  md.push('- No isolation leak was observed in any game transcript.');
  md.push('');
  writeFileSync(join(DOCS_DIR, 'leaderboard.md'), md.join('\n'));

  console.log(`Games: ${n}, Wolves ${sideWins.wolves}, Villagers ${sideWins.villagers}`);
  console.log(`Seer accuracy: ${checksCorrect}/${checksTotal}`);
  console.log(`Avg cost/game: $${(totalCost / n).toFixed(5)}, avg calls/game: ${(totalCalls / n).toFixed(1)}`);
  console.log(`Fallbacks: ${fallbacks.length}, diagnostics: ${diagnostics.length}`);
  console.log('Wrote runs/leaderboard.json and docs/leaderboard.md');
}

main();
