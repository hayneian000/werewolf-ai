// Full-game driver: runs a Werewolf game end to end with AI seats.
// Night (Wolf chat, Wolf kill, Seer check), day debate, vote, repeat
// until a team wins. The driver executes every tool call against the
// engine and records the outcome back into the calling agent's history,
// so the model sees what succeeded and why rejections happened.
//
// Retry semantics (scoped, with error feedback): a rejected tool call is
// recorded into the agent's history and the step is re-planned once, with
// a fresh seat view. Retries are bounded; on exhaustion a deterministic
// fallback runs and is recorded as a fallback in the result, never hidden:
// Wolf kill falls back to the lowest living non-Wolf seat, a vote falls
// back to abstain, a Seer check is skipped (the engine allows a night
// without one).
//
// Safety fuse: maxRounds (default 50) bounds a game that loops forever on
// tied votes. This is a driver fuse, not a game rule: the engine has no
// turn cap, per the spec.

import { WerewolfGame } from '../engine/index.js';
import type { PlayerId, SeerCheck } from '../engine/types.js';
import { WerewolfAgent } from './agent.js';
import type { ToolResultRecord } from './types.js';
import {
  DebateLedger,
  runDebateWindow,
  type DebateEvents,
  type RunDebateOpts,
} from './debate.js';
import { buildGameRecord, type FallbackRecord, type FullGameRecord } from './record.js';
import { dispatchCheckPlayer, dispatchChooseKill, dispatchVote } from './tools.js';
import type { SeatUsage, ToolCall } from './types.js';

export interface DriverSeat {
  seatId: PlayerId;
  agent: WerewolfAgent;
  /** Model label for the record, e.g. 'Gemini 3.8 Flash'. */
  model: string;
}

export interface DriverEvents {
  onDebateMessage?: DebateEvents['onDebateMessage'];
  onDebateWindow?: DebateEvents['onDebateWindow'];
  onDebateToolCall?: DebateEvents['onDebateToolCall'];
  /** Engine validation outcome for a night or vote tool call. */
  onToolCall?: (seatId: number, name: string, ok: boolean, code?: string) => void;
  onNightKill?: (round: number, targetId: number) => void;
  onSeerCheck?: (check: SeerCheck) => void;
  onVote?: (round: number, voterId: number, targetId: number | null) => void;
  onDayElimination?: (round: number, targetId: number | null) => void;
  onFallback?: (fallback: FallbackRecord) => void;
  onGameEnd?: (winner: 'wolves' | 'villagers' | null) => void;
}

export interface DriverOptions {
  /** Driver safety fuse, not a game rule. Default 50. */
  maxRounds?: number;
  /** Tool-call retries per step before the fallback runs. Default 3. */
  maxRetries?: number;
  debate?: RunDebateOpts;
  nightChat?: RunDebateOpts;
  /** Bring your own ledger (the caller keeps one for live meters). */
  ledger?: DebateLedger;
}

export interface GameResult {
  game: WerewolfGame;
  record: FullGameRecord;
  usage: Record<number, SeatUsage>;
  rounds: number;
  ledger: DebateLedger;
  fallbacks: FallbackRecord[];
}

export class MaxRoundsExceeded extends Error {
  constructor(rounds: number, maxRounds: number) {
    super(`Game did not finish within ${maxRounds} rounds (reached round ${rounds}).`);
    this.name = 'MaxRoundsExceeded';
  }
}

const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_MAX_ROUNDS = 50;

function livingNonWolf(game: WerewolfGame): PlayerId[] {
  return game.livingPlayers().filter((p) => p.role !== 'wolf').map((p) => p.id);
}

/** Record "skipped" results for tool calls that will never execute, so
 *  every tool_call keeps exactly one tool response. */
function recordSkipped(agent: WerewolfAgent, calls: ToolCall[], summary: string): void {
  if (calls.length === 0) return;
  agent.recordToolResults(calls.map((tc) => ({ toolCallId: tc.id, ok: false, summary })));
}

interface StepContext {
  game: WerewolfGame;
  seatId: PlayerId;
  maxRetries: number;
  events: DriverEvents;
  errors: Map<number, number>;
  fallbacks: FallbackRecord[];
}

function noteError(ctx: StepContext): void {
  ctx.errors.set(ctx.seatId, (ctx.errors.get(ctx.seatId) ?? 0) + 1);
}

function noteFallback(ctx: StepContext, step: string, reason: string): void {
  const fb: FallbackRecord = { round: ctx.game.getRound(), seatId: ctx.seatId, step, reason };
  ctx.fallbacks.push(fb);
  ctx.events.onFallback?.(fb);
}

/** Night step: Wolf coordination chat, Wolf kills, Seer check, then
 *  resolve. Kept as one function because the kill prompts need the Wolf
 *  chat ledger held by the driver. */
async function runNight(
  game: WerewolfGame,
  seats: DriverSeat[],
  ledger: DebateLedger,
  ctx: Omit<StepContext, 'seatId'>,
  events: DriverEvents,
  opts: DriverOptions,
): Promise<void> {
  const round = game.getRound();
  const livingWolves = game.livingPlayers().filter((p) => p.role === 'wolf');
  const wolfSeats = seats.filter((s) => livingWolves.some((p) => p.id === s.seatId));

  // Wolf coordination chat, Wolves only. Skipped when no Wolf is alive
  // (the game would already be over) or only one Wolf remains and it has
  // no partner to coordinate with: a lone Wolf still gets the window, so
  // its chat behaviour stays uniform, but it will simply end the chat.
  if (wolfSeats.length > 0) {
    await runDebateWindow(
      game,
      wolfSeats.map((s) => ({ seatId: s.seatId, agent: s.agent })),
      'wolves',
      ledger,
      {
        onDebateMessage: events.onDebateMessage,
        onDebateWindow: events.onDebateWindow,
        onDebateToolCall: events.onDebateToolCall,
      },
      opts.nightChat,
    );
  }

  // Each living Wolf names a victim, with retries and a fallback.
  for (const wolf of wolfSeats) {
    const seatCtx: StepContext = { ...ctx, seatId: wolf.seatId };
    let submitted = false;
    for (let attempt = 0; attempt <= ctx.maxRetries; attempt++) {
      const view = game.seatView(wolf.seatId);
      const { toolCalls } = await wolf.agent.nightKillAct(view, ledger.wolfMessages());
      const killCall = toolCalls.find((tc) => tc.name === 'choose_kill');
      const results: ToolResultRecord[] = [];
      if (!killCall) {
        recordSkipped(wolf.agent, toolCalls, 'skipped: no choose_kill in this turn');
        if (toolCalls.length > 0) noteError(seatCtx);
        continue;
      }
      const rest = toolCalls.filter((tc) => tc.id !== killCall.id);
      const dispatch = dispatchChooseKill(game, wolf.seatId, killCall.arguments);
      events.onToolCall?.(wolf.seatId, 'choose_kill', dispatch.ok, dispatch.ok ? undefined : dispatch.code);
      if (dispatch.ok) {
        results.push({ toolCallId: killCall.id, ok: true, summary: dispatch.summary });
        recordSkipped(wolf.agent, rest, 'skipped: kill already submitted');
        wolf.agent.recordToolResults(results);
        submitted = true;
        break;
      }
      noteError(seatCtx);
      results.push({
        toolCallId: killCall.id,
        ok: false,
        summary: `rejected [${dispatch.code}]: ${dispatch.error}`,
      });
      recordSkipped(wolf.agent, rest, 'skipped: not attempted after a rejected kill');
      wolf.agent.recordToolResults(results);
    }
    if (!submitted) {
      const fallbackTarget = livingNonWolf(game)[0];
      if (fallbackTarget === undefined) throw new Error('No living non-Wolf seat for the Wolf kill fallback.');
      game.submitWolfKill(wolf.seatId, fallbackTarget);
      noteFallback(seatCtx, 'choose_kill', `no valid kill after ${ctx.maxRetries + 1} attempts; fell back to seat ${fallbackTarget}`);
    }
  }

  // The Seer checks one player, if alive. Optional: no check, or a failed
  // check after retries, just means tonight has no check.
  const seer = game.livingPlayers().find((p) => p.role === 'seer');
  if (seer) {
    const seerSeat = seats.find((s) => s.seatId === seer.id);
    if (!seerSeat) throw new Error(`No agent configured for Seer seat ${seer.id}.`);
    const seatCtx: StepContext = { ...ctx, seatId: seer.id };
    for (let attempt = 0; attempt <= ctx.maxRetries; attempt++) {
      const view = game.seatView(seer.id);
      const { toolCalls } = await seerSeat.agent.nightCheckAct(view);
      const checkCall = toolCalls.find((tc) => tc.name === 'check_player');
      if (!checkCall) {
        recordSkipped(seerSeat.agent, toolCalls, 'skipped: no check_player in this turn');
        break; // the Seer chose not to check tonight
      }
      const rest = toolCalls.filter((tc) => tc.id !== checkCall.id);
      const dispatch = dispatchCheckPlayer(game, seer.id, checkCall.arguments);
      events.onToolCall?.(seer.id, 'check_player', dispatch.ok, dispatch.ok ? undefined : dispatch.code);
      if (dispatch.ok) {
        seerSeat.agent.recordToolResults([{ toolCallId: checkCall.id, ok: true, summary: dispatch.summary }]);
        recordSkipped(seerSeat.agent, rest, 'skipped: check already submitted');
        if (dispatch.check) events.onSeerCheck?.(dispatch.check);
        break;
      }
      noteError(seatCtx);
      seerSeat.agent.recordToolResults([
        { toolCallId: checkCall.id, ok: false, summary: `rejected [${dispatch.code}]: ${dispatch.error}` },
      ]);
      recordSkipped(seerSeat.agent, rest, 'skipped: not attempted after a rejected check');
      if (attempt === ctx.maxRetries) {
        noteFallback(seatCtx, 'check_player', `no valid check after ${ctx.maxRetries + 1} attempts; night resolves without a check`);
      }
    }
  }

  const kill = game.resolveNight();
  events.onNightKill?.(round, kill.targetId);
}

/** Ask every living seat to vote, with retries and an abstain fallback. */
async function runVote(
  game: WerewolfGame,
  seats: DriverSeat[],
  ledger: DebateLedger,
  baseCtx: Omit<StepContext, 'seatId'>,
  events: DriverEvents,
  maxRetries: number,
): Promise<void> {
  const round = game.getRound();
  const publicMessages = ledger.publicMessages();
  for (const seat of seats) {
    if (!game.getPlayer(seat.seatId).alive) continue;
    const ctx: StepContext = { ...baseCtx, seatId: seat.seatId };
    let submitted = false;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const view = game.seatView(seat.seatId);
      const { toolCalls } = await seat.agent.voteAct(view, publicMessages);
      const voteCall = toolCalls.find((tc) => tc.name === 'vote_player');
      if (!voteCall) {
        recordSkipped(seat.agent, toolCalls, 'skipped: no vote_player in this turn');
        continue;
      }
      const rest = toolCalls.filter((tc) => tc.id !== voteCall.id);
      const dispatch = dispatchVote(game, seat.seatId, voteCall.arguments);
      events.onToolCall?.(seat.seatId, 'vote_player', dispatch.ok, dispatch.ok ? undefined : dispatch.code);
      if (dispatch.ok) {
        seat.agent.recordToolResults([{ toolCallId: voteCall.id, ok: true, summary: dispatch.summary }]);
        recordSkipped(seat.agent, rest, 'skipped: vote already submitted');
        events.onVote?.(round, seat.seatId, (voteCall.arguments.target_id as number | null) ?? null);
        submitted = true;
        break;
      }
      noteError(ctx);
      seat.agent.recordToolResults([
        { toolCallId: voteCall.id, ok: false, summary: `rejected [${dispatch.code}]: ${dispatch.error}` },
      ]);
      recordSkipped(seat.agent, rest, 'skipped: not attempted after a rejected vote');
    }
    if (!submitted) {
      game.submitVote(seat.seatId, null);
      noteFallback(ctx, 'vote_player', `no valid vote after ${maxRetries + 1} attempts; fell back to abstain`);
      events.onVote?.(round, seat.seatId, null);
    }
  }
}

export async function runGame(
  game: WerewolfGame,
  seats: DriverSeat[],
  events: DriverEvents = {},
  opts: DriverOptions = {},
): Promise<GameResult> {
  if (seats.length !== 7) {
    throw new Error(`Driver needs 7 seats: got ${seats.length}.`);
  }
  for (const s of seats) {
    if (!s.agent) throw new Error(`Seat ${s.seatId} has no agent.`);
  }
  const maxRounds = opts.maxRounds ?? DEFAULT_MAX_ROUNDS;
  const maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
  const ledger = opts.ledger ?? new DebateLedger(game.gameId);
  const errors = new Map<number, number>();
  const fallbacks: FallbackRecord[] = [];
  const baseCtx: Omit<StepContext, 'seatId'> = {
    game,
    maxRetries,
    events,
    errors,
    fallbacks,
  };

  while (!game.isOver()) {
    if (game.getRound() > maxRounds) throw new MaxRoundsExceeded(game.getRound(), maxRounds);

    // Night: Wolf chat, Wolf kills, Seer check, then resolve.
    await runNight(game, seats, ledger, baseCtx, events, opts);
    if (game.isOver()) break;

    // Day: public debate, then the vote, then resolve.
    const livingSeats = seats.filter((s) => game.getPlayer(s.seatId).alive);
    await runDebateWindow(
      game,
      livingSeats.map((s) => ({ seatId: s.seatId, agent: s.agent })),
      'public',
      ledger,
      {
        onDebateMessage: events.onDebateMessage,
        onDebateWindow: events.onDebateWindow,
        onDebateToolCall: events.onDebateToolCall,
      },
      opts.debate,
    );
    if (game.isOver()) break;
    await runVote(game, seats, ledger, baseCtx, events, maxRetries);
    const dayRound = game.getRound();
    const eliminated = game.resolveDay();
    events.onDayElimination?.(dayRound, eliminated);
  }

  events.onGameEnd?.(game.getWinner());
  const usage: Record<number, SeatUsage> = {};
  for (const s of seats) {
    const u = s.agent.usage;
    usage[s.seatId] = { ...u, errors: u.errors + (errors.get(s.seatId) ?? 0) };
  }
  const record = buildGameRecord(game, ledger, seats, usage, fallbacks);
  return { game, record, usage, rounds: game.getRound(), ledger, fallbacks };
}
