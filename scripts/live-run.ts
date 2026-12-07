// Live runner for Werewolf Phase 3: spike first, then one real game.
// Run ONLY through scripts/run-live.py, which obtains the OpenRouter
// credential surrogate and passes it in the environment. Never run this
// with a real key on the command line, and never log the key: this file
// prints costs, tokens, and game events only, never credentials.
//
// Modes:
//   --mode spike   1-2 live calls on the cheapest model, plus offline
//                  isolation checks. Exits non-zero if anything fails.
//   --mode game    Exactly one full live game. Requires the spike to
//                  have passed first (reads runs/spike-summary.json
//                  for the spike cost, so spike + game stay under $2).
//
// Cost fuse: spike + game together must stay under $2.00 total.

import { writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WerewolfGame } from '../src/engine/index.js';
import {
  WerewolfAgent,
  OpenRouterProvider,
  LIVE_COST_NOTE,
  runGame,
  buildAttemptDiagnostic,
  buildDebatePrompt,
  visibleMessages,
  type ChatMessage,
  type ProviderAdapter,
  type CompleteRequest,
  type CompleteResponse,
} from '../src/agents/index.js';
import type { Role } from '../src/engine/types.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RUNS_DIR = join(ROOT, 'runs');
const SPIKE_FILE = join(RUNS_DIR, 'spike-summary.json');
const SPIKE2_FILE = join(RUNS_DIR, 'spike-summary-2.json');
const SPIKE3_FILE = join(RUNS_DIR, 'spike-summary-3.json');
const GAME_ID = 'w-20261206-002';
const TOTAL_FUSE_USD = 2.0;

const DEEPSEEK = 'deepseek/deepseek-v4.1-flash';
const HAIKU = 'anthropic/claude-haiku-5.5';
const SPARK = 'meta/muse-spark-1.3-contributor';
const LUNA = 'openai/gpt-5.6-luna';
const GEMINI = 'google/gemini-3.8-flash';

/** Fixed roles for the live game. Wolves at seats 0 and 3, Seer at 2. */
const GAME_ROLES: Role[] = ['wolf', 'villager', 'seer', 'wolf', 'villager', 'villager', 'villager'];
/** Model per seat, game 002 rotation. Game 001 had DeepSeek/Spark as
 *  Wolves and Gemini as Seer; game 002 gives Wolf seats to Haiku and
 *  Gemini and the Seer seat to Spark. Haiku and DeepSeek repeat. */
const GAME_MODELS = [HAIKU, LUNA, SPARK, GEMINI, DEEPSEEK, HAIKU, DEEPSEEK];
const GAME_MODEL_LABELS = [
  'Claude Haiku 5.5',
  'GPT-5.6 Luna',
  'Muse Spark 1.3 Contributor',
  'Gemini 3.8 Flash',
  'DeepSeek V4.1 Flash',
  'Claude Haiku 5.5',
  'DeepSeek V4.1 Flash',
];

function getApiKey(): string {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error('OPENROUTER_API_KEY is not set. Run through scripts/run-live.py.');
  return key;
}

/** Provider wrapper that trips a hard cost fuse. The inner call has
 *  already been charged when the fuse trips, so the runner reports the
 *  spent total and stops instead of starting another call. */
class FuseProvider implements ProviderAdapter {
  readonly id = 'openrouter' as const;
  readonly label = 'OpenRouter (cost-fused)';
  private spentUsd = 0;
  constructor(
    private readonly inner: OpenRouterProvider,
    private readonly limitUsd: number,
  ) {}
  get spent(): number {
    return this.spentUsd;
  }
  async complete(req: CompleteRequest): Promise<CompleteResponse> {
    const resp = await this.inner.complete(req);
    this.spentUsd += resp.costUsd ?? 0;
    if (this.spentUsd > this.limitUsd) {
      throw new Error(
        `Cost fuse tripped: $${this.spentUsd.toFixed(4)} spent, limit $${this.limitUsd.toFixed(2)}. Stopping.`,
      );
    }
    return resp;
  }
}

function log(obj: Record<string, unknown>): void {
  console.log(JSON.stringify(obj));
}

/** Offline isolation checks: no live calls. Returns the list of failures
 *  (empty means pass). */
function isolationChecks(): string[] {
  const failures: string[] = [];
  const game = new WerewolfGame({ gameId: 'spike-iso', roles: GAME_ROLES });
  // The Seer (seat 2) checks seat 0, a Wolf, through the engine.
  const check = game.submitSeerCheck(2, 0);
  const wolfMsg: ChatMessage = {
    seq: 0,
    round: 1,
    channel: 'wolves',
    senderId: 0,
    text: 'SECRET_WOLF_PLAN_XYZ: kill seat 2 tonight',
    tokens: 0,
  };
  const publicMsg: ChatMessage = {
    seq: 1,
    round: 1,
    channel: 'public',
    senderId: 1,
    text: 'I trust no one yet.',
    tokens: 0,
  };
  for (let seatId = 0; seatId < 7; seatId++) {
    const view = game.seatView(seatId);
    const prompt = buildDebatePrompt(view, [wolfMsg, publicMsg], 2500);
    const role = GAME_ROLES[seatId] as Role;
    if (!prompt.includes(`Role: ${role}`)) failures.push(`seat ${seatId}: prompt missing its own role`);
    if (role !== 'wolf' && prompt.includes('SECRET_WOLF_PLAN_XYZ')) {
      failures.push(`seat ${seatId} (${role}): prompt leaks Wolf chat`);
    }
    if (role === 'wolf' && !prompt.includes('SECRET_WOLF_PLAN_XYZ')) {
      failures.push(`seat ${seatId} (wolf): prompt missing Wolf chat it should see`);
    }
    if (role !== 'seer' && prompt.includes(`Seat 0 is ${check.result}`)) {
      failures.push(`seat ${seatId} (${role}): prompt leaks Seer check result`);
    }
    if (role === 'seer' && !prompt.includes(`Seat 0 is ${check.result}`)) {
      failures.push(`seat ${seatId} (seer): prompt missing its own Seer check`);
    }
    const visible = visibleMessages(view, [wolfMsg, publicMsg]);
    if (role !== 'wolf' && visible.some((m) => m.channel === 'wolves')) {
      failures.push(`seat ${seatId} (${role}): visibleMessages leaks Wolf chat`);
    }
  }
  return failures;
}

async function runSpike(outputFile: string = SPIKE_FILE): Promise<void> {
  const started = Date.now();
  const isoFailures = isolationChecks();
  log({ step: 'isolation-checks', failures: isoFailures, passed: isoFailures.length === 0 });
  if (isoFailures.length > 0) {
    throw new Error(`Isolation checks failed: ${isoFailures.join('; ')}`);
  }

  const fuse = new FuseProvider(new OpenRouterProvider(), 0.5);
  const apiKey = getApiKey();
  const game = new WerewolfGame({ gameId: 'spike-live', roles: GAME_ROLES });
  // Seat 1 is a Villager. Vote first (1 call), then debate (1 call).
  const agent = new WerewolfAgent({
    seatId: 1,
    provider: fuse,
    model: DEEPSEEK,
    getApiKey: () => apiKey,
    maxTokens: 4096,
  });
  const view = game.seatView(1);
  const vote = await agent.voteAct(view, []);
  const voteCall = vote.toolCalls.find((tc) => tc.name === 'vote_player');
  // Diagnose the vote attempt with the new instrumentation, live: this
  // is the call that would have shown seat 5's failure in game 001.
  const voteDiagnostic = buildAttemptDiagnostic({
    step: 'vote_player',
    round: game.getRound(),
    seatId: 1,
    attempt: 0,
    model: 'DeepSeek V4.1 Flash',
    expectedTool: 'vote_player',
    text: vote.text,
    toolCalls: vote.toolCalls,
    finishReason: vote.stopReason,
    inputTokens: vote.usage.inputTokens,
    outputTokens: vote.usage.outputTokens,
    costUsd: vote.usage.costUsd,
  });
  log({
    step: 'spike-vote-call',
    model: DEEPSEEK,
    toolCalls: vote.toolCalls.map((tc) => tc.name),
    voteTarget: voteCall?.arguments.target_id ?? null,
    inputTokens: vote.usage.inputTokens,
    outputTokens: vote.usage.outputTokens,
    costUsd: vote.usage.costUsd,
    voteDiagnostic,
  });
  if (!voteCall) throw new Error('Spike failed: DeepSeek made no vote_player tool call.');

  let debate = await agent.debateAct(view, [], 2500);
  let debateCalls = debate.toolCalls.map((tc) => tc.name);
  if (!debateCalls.includes('send_message')) {
    // One retry: a text-only reply ends the debate with nothing said.
    debate = await agent.debateAct(view, [], 2500);
    debateCalls = debate.toolCalls.map((tc) => tc.name);
  }
  log({
    step: 'spike-debate-call',
    model: DEEPSEEK,
    toolCalls: debateCalls,
    inputTokens: debate.usage.inputTokens,
    outputTokens: debate.usage.outputTokens,
    costUsd: debate.usage.costUsd,
  });
  if (!debateCalls.includes('send_message')) {
    throw new Error('Spike failed: DeepSeek made no send_message tool call after a retry.');
  }

  const usage = agent.usage;
  const summary = {
    mode: 'spike',
    passed: true,
    model: DEEPSEEK,
    calls: usage.calls,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    costUsd: usage.costUsd,
    isolationChecksPassed: true,
    durationMs: Date.now() - started,
    fuseLimitUsd: 0.5,
    spentUsd: fuse.spent,
    voteDiagnostic,
    at: new Date().toISOString(),
  };
  mkdirSync(RUNS_DIR, { recursive: true });
  writeFileSync(outputFile, JSON.stringify(summary, null, 2));
  log({ step: 'spike-summary', ...summary, file: outputFile });
}

async function runLiveGame(): Promise<void> {
  const started = Date.now();
  let spikeCost = 0;
  if (existsSync(SPIKE_FILE)) {
    spikeCost = (JSON.parse(readFileSync(SPIKE_FILE, 'utf-8')) as { costUsd: number }).costUsd ?? 0;
  }
  const gameFuse = TOTAL_FUSE_USD - spikeCost;
  log({ step: 'game-start', gameId: GAME_ID, spikeCostUsd: spikeCost, gameFuseUsd: gameFuse, roles: GAME_ROLES, models: GAME_MODELS });
  if (gameFuse <= 0) throw new Error(`No fuse headroom left: spike already cost $${spikeCost}.`);

  const fuse = new FuseProvider(new OpenRouterProvider(), gameFuse);
  const apiKey = getApiKey();
  const game = new WerewolfGame({ gameId: GAME_ID, roles: GAME_ROLES });
  const seats = GAME_MODELS.map((model, seatId) => ({
    seatId,
    model: GAME_MODEL_LABELS[seatId] as string,
    agent: new WerewolfAgent({
      seatId,
      provider: fuse,
      model,
      getApiKey: () => apiKey,
      maxTokens: 4096,
    }),
  }));

  const result = await runGame(
    game,
    seats,
    {
      onDebateMessage: (msg) => log({ event: 'debate', round: msg.round, channel: msg.channel, seat: msg.senderId, text: msg.text }),
      onNightKill: (round, targetId) => log({ event: 'night-kill', round, targetId }),
      onSeerCheck: (check) => log({ event: 'seer-check', round: check.round, seer: check.seerId, target: check.targetId, result: check.result }),
      onVote: (round, voterId, targetId) => log({ event: 'vote', round, voter: voterId, target: targetId }),
      onDayElimination: (round, targetId) => log({ event: 'day-elimination', round, target: targetId }),
      onFallback: (fb) => log({ event: 'fallback', ...fb }),
      onGameEnd: (winner) => log({ event: 'game-end', winner }),
    },
    { costNote: LIVE_COST_NOTE },
  );

  const totalCost = Object.values(result.usage).reduce((sum, u) => sum + u.costUsd, 0);
  const totalCalls = Object.values(result.usage).reduce((sum, u) => sum + u.calls, 0);
  const totalIn = Object.values(result.usage).reduce((sum, u) => sum + u.inputTokens, 0);
  const totalOut = Object.values(result.usage).reduce((sum, u) => sum + u.outputTokens, 0);
  const perSeat = Object.entries(result.usage).map(([seatId, u]) => ({
    seat: Number(seatId),
    model: GAME_MODELS[Number(seatId)],
    role: GAME_ROLES[Number(seatId)],
    calls: u.calls,
    inputTokens: u.inputTokens,
    outputTokens: u.outputTokens,
    costUsd: u.costUsd,
    errors: u.errors,
  }));
  const summary = {
    mode: 'game',
    gameId: GAME_ID,
    winner: result.record.winner,
    rounds: result.rounds,
    durationMs: Date.now() - started,
    totalCostUsd: totalCost,
    spikeCostUsd: spikeCost,
    combinedCostUsd: spikeCost + totalCost,
    totalCalls,
    totalInputTokens: totalIn,
    totalOutputTokens: totalOut,
    perSeat,
    messages: result.record.debate.messages.length,
    fallbacks: result.fallbacks,
    nightKills: result.record.nightKills,
    seerChecks: result.record.seerChecks,
    dayVotes: result.record.dayVotes,
  };
  mkdirSync(RUNS_DIR, { recursive: true });
  const recordPath = join(RUNS_DIR, `${GAME_ID}.json`);
  writeFileSync(recordPath, JSON.stringify(result.record, null, 2));
  writeFileSync(join(RUNS_DIR, `${GAME_ID}-summary.json`), JSON.stringify(summary, null, 2));
  log({ step: 'game-summary', ...summary, recordFile: recordPath });
}

async function main(): Promise<void> {
  const mode = process.argv.find((a) => a.startsWith('--mode='))?.slice('--mode='.length);
  if (mode === 'spike') await runSpike();
  else if (mode === 'spike2') await runSpike(SPIKE2_FILE);
  else if (mode === 'spike3') await runSpike(SPIKE3_FILE);
  else if (mode === 'game') await runLiveGame();
  else throw new Error('Usage: live-run.ts --mode=spike | --mode=spike2 | --mode=spike3 | --mode=game');
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  log({ step: 'error', error: message });
  process.exit(1);
});
