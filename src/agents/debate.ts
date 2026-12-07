// Debate windows: freeform talk between seats, bounded by token budgets.
// One window per day (public, every living seat) and one Wolf-only window
// per night (living Wolves only, so the Wolves can agree on a victim).
// The game enforces nothing about WHAT is said, only HOW MUCH (per-seat
// token budgets) and WHO can hear it (public vs wolves-only). Everything
// said is recorded in the DebateLedger, which feeds the end-of-game record.
//
// Shape follows the Axis and Allies diplomacy window (agents/diplomacy.ts):
// round-robin turns, one provider round-trip per turn, budget per seat per
// window, backstop iterations, strikes for fully-rejected turns.

import { WerewolfGame } from '../engine/index.js';
import type { PlayerId } from '../engine/types.js';
import type { WerewolfAgent } from './agent.js';
import { validateMessageText, validateRecipients } from './tools.js';
import { buildAttemptDiagnostic } from './types.js';
import type { AttemptDiagnostic, ChatChannel, ChatMessage, ToolResultRecord } from './types.js';

/** Debate token budget per AI seat per day. Tunable; recorded in the record. */
export const DEBATE_BUDGET_PER_DAY = 2500;

/** Wolf night-chat token budget per Wolf per night. Tunable; recorded. */
export const NIGHT_CHAT_BUDGET_PER_NIGHT = 1000;

/**
 * Anti-runaway fuse: max turns per seat per window. Not a gameplay rule,
 * it only bounds a seat that never says done and never runs dry.
 */
export const DEBATE_BACKSTOP_ITERATIONS = 12;

/**
 * Consecutive fully-rejected turns (no accepted message, no end signal)
 * before a seat is marked done. Rejections cost no budget, so without this
 * a seat could burn unlimited real provider calls on malformed messages.
 */
export const DEBATE_MAX_STRIKES = 2;

export class DebateLedger {
  readonly gameId: string;
  readonly messages: ChatMessage[] = [];
  /** Diagnostics for turns that produced no accepted message and no end
   *  signal: the silent-failure case, same as a failed vote. */
  readonly diagnostics: AttemptDiagnostic[] = [];
  /** spend[seatId][round] = chat tokens charged to that seat that round. */
  readonly spend: Record<number, Record<number, number>> = {};
  /** Effective window constants for this game (set by the first window). */
  debateBudgetPerDay: number = DEBATE_BUDGET_PER_DAY;
  nightChatBudgetPerNight: number = NIGHT_CHAT_BUDGET_PER_NIGHT;
  backstopIterations: number = DEBATE_BACKSTOP_ITERATIONS;
  private seqCounter = 0;

  constructor(gameId?: string) {
    this.gameId = gameId ?? `game-${Date.now().toString(36)}`;
  }

  recordMessage(m: Omit<ChatMessage, 'seq'>): ChatMessage {
    const rec: ChatMessage = { ...m, seq: this.seqCounter++ };
    this.messages.push(rec);
    return rec;
  }

  recordDiagnostic(d: AttemptDiagnostic): AttemptDiagnostic {
    this.diagnostics.push(d);
    return d;
  }

  recordSpend(seatId: number, round: number, tokens: number): void {
    const r = (this.spend[seatId] ??= {});
    r[round] = (r[round] ?? 0) + tokens;
  }

  spendFor(seatId: number, round: number): number {
    return this.spend[seatId]?.[round] ?? 0;
  }

  /** Public messages only, in order. What every living seat can see. */
  publicMessages(): ChatMessage[] {
    return this.messages.filter((m) => m.channel === 'public');
  }

  /** Wolf-only messages, in order. What only living Wolves can see. */
  wolfMessages(): ChatMessage[] {
    return this.messages.filter((m) => m.channel === 'wolves');
  }
}

export interface DebateSeat {
  seatId: PlayerId;
  agent: WerewolfAgent;
}

export interface DebateEvents {
  /** A message was accepted into the ledger. */
  onDebateMessage?: (msg: ChatMessage) => void;
  /** Window opened/closed for a round and channel. */
  onDebateWindow?: (round: number, channel: ChatChannel, open: boolean) => void;
  /** Engine validation outcome for an AI seat's send_message. */
  onDebateToolCall?: (seatId: number, name: string, ok: boolean, code?: string) => void;
}

export interface RunDebateOpts {
  budgetPerSeat?: number;
  backstopIterations?: number;
  maxStrikes?: number;
}

interface DebateTurnOutcome {
  /** The seat is done with this window. */
  finished: boolean;
  /** Whether the turn's tokens charge against the budget: true when the
   *  turn produced at least one accepted message or an end signal.
   *  Fully-rejected (or empty) turns cost no budget. */
  charged: boolean;
  inputTokens: number;
  outputTokens: number;
}

/**
 * One AI seat's turn in a window: a single provider round-trip, then
 * dispatch each send_message through validation and record it. The end
 * signal (end_debate / end_night_chat) is consumed here, never dispatched.
 * Outcomes are recorded back into the agent's history (transcript validity
 * plus rejection feedback).
 */
async function debateTurn(
  game: WerewolfGame,
  agent: WerewolfAgent,
  seatId: PlayerId,
  channel: ChatChannel,
  budgetRemaining: number,
  ledger: DebateLedger,
  events: DebateEvents,
  attempt = 0,
): Promise<DebateTurnOutcome> {
  const view = game.seatView(seatId);
  const endName = channel === 'public' ? 'end_debate' : 'end_night_chat';
  const visible = channel === 'public' ? ledger.publicMessages() : ledger.wolfMessages();
  const result =
    channel === 'public'
      ? await agent.debateAct(view, visible, budgetRemaining)
      : await agent.nightChatAct(view, visible, budgetRemaining);
  const { toolCalls, usage, text, stopReason } = result;
  const turnTokens = usage.inputTokens + usage.outputTokens;
  const results: ToolResultRecord[] = [];
  const sent: ChatMessage[] = [];
  let finished = toolCalls.length === 0;
  let sawEnd = false;
  let acceptedAny = false;

  let i = 0;
  for (; i < toolCalls.length; i++) {
    const tc = toolCalls[i] as { id: string; name: string; arguments: Record<string, unknown> };
    if (tc.name === endName) {
      results.push({ toolCallId: tc.id, ok: true, summary: `ok: leaving the ${channel === 'public' ? 'debate' : 'night chat'}` });
      sawEnd = true;
      finished = true;
      i++;
      break;
    }
    if (tc.name !== 'send_message') {
      results.push({
        toolCallId: tc.id,
        ok: false,
        summary: `rejected [unknown_tool]: "${tc.name}" is not available here (only send_message and ${endName})`,
      });
      i++;
      break;
    }
    const textCheck = validateMessageText(tc.arguments.text);
    const recipCheck = validateRecipients(channel === 'public' ? 'debate' : 'night-chat', tc.arguments.recipients);
    const failed = !textCheck.ok ? textCheck : !recipCheck.ok ? recipCheck : null;
    if (failed) {
      events.onDebateToolCall?.(seatId, 'send_message', false, failed.code);
      results.push({ toolCallId: tc.id, ok: false, summary: `rejected [${failed.code}]: ${failed.error}` });
      i++;
      break;
    }
    acceptedAny = true;
    const msg = ledger.recordMessage({
      round: game.getRound(),
      channel,
      senderId: seatId,
      text: (textCheck as { ok: true; text: string }).text,
      tokens: 0, // filled below once charging is decided
    });
    sent.push(msg);
    events.onDebateMessage?.(msg);
    events.onDebateToolCall?.(seatId, 'send_message', true);
    results.push({ toolCallId: tc.id, ok: true, summary: 'ok: sent message' });
  }
  for (; i < toolCalls.length; i++) {
    const tc = toolCalls[i] as { id: string };
    results.push({ toolCallId: tc.id, ok: false, summary: 'skipped: not attempted' });
  }
  agent.recordToolResults(results);

  const charged = acceptedAny || sawEnd;
  if (charged) {
    for (const m of sent) m.tokens = turnTokens;
  }
  if (!charged) {
    // Silent or rejected turn: diagnose it the same way as a failed vote,
    // so a seat that keeps talking without ever sending a message is
    // visible in the record instead of just burning strikes.
    const rejected = results.find((r) => !r.ok);
    ledger.recordDiagnostic(
      buildAttemptDiagnostic({
        step: channel === 'public' ? 'debate' : 'night-chat',
        round: game.getRound(),
        seatId,
        attempt,
        model: agent.getModel(),
        expectedTool: 'send_message',
        text,
        toolCalls,
        finishReason: stopReason,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        ...(rejected
          ? {
              dispatchCode: rejected.summary.includes('[bad_args]') ? 'bad_args' : 'rejected',
              dispatchError: rejected.summary,
            }
          : {}),
      }),
    );
  }
  return { finished, charged, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens };
}

/**
 * Run one chat window for the current round. Seats speak round-robin in
 * seat order (living seats only). A seat's turn ends when it calls the end
 * signal, sends nothing, exhausts its budget, hits the backstop, or
 * accumulates too many consecutive fully-rejected turns. The window closes
 * when every seat is done.
 */
export async function runDebateWindow(
  game: WerewolfGame,
  seats: DebateSeat[],
  channel: ChatChannel,
  ledger: DebateLedger,
  events: DebateEvents = {},
  opts: RunDebateOpts = {},
): Promise<void> {
  const budget =
    opts.budgetPerSeat ?? (channel === 'public' ? DEBATE_BUDGET_PER_DAY : NIGHT_CHAT_BUDGET_PER_NIGHT);
  const backstop = opts.backstopIterations ?? DEBATE_BACKSTOP_ITERATIONS;
  const maxStrikes = opts.maxStrikes ?? DEBATE_MAX_STRIKES;
  const round = game.getRound();
  if (channel === 'public') ledger.debateBudgetPerDay = budget;
  else ledger.nightChatBudgetPerNight = budget;
  ledger.backstopIterations = backstop;

  const order = seats.map((s) => s.seatId).filter((id) => game.getPlayer(id).alive);
  if (order.length === 0) return;

  events.onDebateWindow?.(round, channel, true);
  try {
    const done = new Set<number>();
    const spent = new Map<number, number>();
    const iterations = new Map<number, number>();
    const strikes = new Map<number, number>();
    let guard = 0;

    while (done.size < order.length) {
      // Absolute fuse on top of the per-seat backstop.
      if (++guard > backstop * order.length + order.length) break;
      let progressed = false;
      for (const seatId of order) {
        if (done.has(seatId)) continue;
        if ((iterations.get(seatId) ?? 0) >= backstop) {
          done.add(seatId);
          continue;
        }
        iterations.set(seatId, (iterations.get(seatId) ?? 0) + 1);
        progressed = true;
        const seat = seats.find((s) => s.seatId === seatId);
        if (!seat) throw new Error(`No agent configured for seat ${seatId}.`);
        const remaining = budget - (spent.get(seatId) ?? 0);
        if (remaining <= 0) {
          done.add(seatId); // budget exhausted: silent for the rest of the window
          continue;
        }
        const turn = await debateTurn(game, seat.agent, seatId, channel, remaining, ledger, events, iterations.get(seatId) ?? 0);
        if (turn.charged) {
          const t = turn.inputTokens + turn.outputTokens;
          spent.set(seatId, (spent.get(seatId) ?? 0) + t);
          ledger.recordSpend(seatId, round, t);
          if (channel === 'public') seat.agent.chargeDebate(turn.inputTokens, turn.outputTokens);
          else seat.agent.chargeNightChat(turn.inputTokens, turn.outputTokens);
          strikes.set(seatId, 0);
        } else {
          const s = (strikes.get(seatId) ?? 0) + 1;
          strikes.set(seatId, s);
          if (s >= maxStrikes) done.add(seatId);
        }
        if (turn.finished) done.add(seatId);
      }
      if (!progressed) break;
    }
  } finally {
    events.onDebateWindow?.(round, channel, false);
  }
}
