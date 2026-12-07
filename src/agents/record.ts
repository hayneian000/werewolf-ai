// End-of-game record for a Werewolf game. Extends the engine's internal
// GameRecord with everything the driver collected: debate and Wolf-chat
// messages, per-seat usage, model labels, and fallbacks. The full record
// is public only after the game ends; the driver never shows it to seats
// while live. No invented moments: moments are picked from this record
// only, in a later phase.
//
// Cost honesty: every cost in this record is mock. The mock provider is
// free (costUsd 0) and its token counts are simulated (100 in / 20 out
// per call). Real provider costs replace these numbers in a later phase;
// until then the record says so in plain text.

import type { WerewolfGame } from '../engine/index.js';
import type { AttemptDiagnostic, ChatMessage, SeatUsage } from './types.js';
import type { DebateLedger } from './debate.js';
import type { DriverSeat } from './driver.js';

/** One driver fallback: a step the model failed to complete, resolved by
 *  a deterministic default. Recorded, never hidden. */
export interface FallbackRecord {
  round: number;
  seatId: number;
  step: string;
  reason: string;
  /** Per-attempt diagnostics for the failed attempts that led here.
   *  Added after game w-20261206-001 seat 5, whose 4 failed votes had
   *  no diagnostics at all. */
  diagnostics?: AttemptDiagnostic[];
}

export interface FullGameRecord {
  experimentSlug: 'werewolf';
  gameId: string;
  winner: 'wolves' | 'villagers' | null;
  rounds: number;
  seats: Array<{ id: number; model: string; role: string }>;
  players: ReturnType<WerewolfGame['getPlayers']>;
  nightKills: ReturnType<WerewolfGame['getNightKills']>;
  seerChecks: ReturnType<WerewolfGame['getSeerChecks']>;
  dayVotes: ReturnType<WerewolfGame['getDayVotes']>;
  events: ReturnType<WerewolfGame['getEvents']>;
  debate: {
    debateBudgetPerDay: number;
    nightChatBudgetPerNight: number;
    backstopIterations: number;
    messages: ChatMessage[];
    spend: Record<number, Record<number, number>>;
  };
  usage: Record<number, SeatUsage>;
  fallbacks: FallbackRecord[];
  /** Every failed attempt diagnostic in the game: votes, kills, checks,
   *  and debate turns that produced no valid tool call. Successful
   *  attempts are not listed here; their outcome is in the game record
   *  itself (votes, kills, checks, messages). */
  attemptDiagnostics: AttemptDiagnostic[];
  /** Plain-text cost note, so nobody mistakes mock numbers for real spend. */
  costNote: string;
}

export const MOCK_COST_NOTE =
  'All costs are mock: 0 USD. Token counts are simulated (100 input / 20 output tokens per mock provider call). ' +
  'Real provider costs replace these numbers when a live provider is wired in.';

export const LIVE_COST_NOTE =
  'Live costs: per-seat costUsd comes from the provider response (OpenRouter usage.cost when reported, ' +
  'otherwise priced from the model catalog rates in src/agents/openrouter.ts). Token counts are real.';

export function buildGameRecord(
  game: WerewolfGame,
  ledger: DebateLedger,
  seats: DriverSeat[],
  usage: Record<number, SeatUsage>,
  fallbacks: FallbackRecord[],
  costNote: string = MOCK_COST_NOTE,
  attemptDiagnostics: AttemptDiagnostic[] = [],
): FullGameRecord {
  const engineRecord = game.record();
  return {
    experimentSlug: 'werewolf',
    gameId: game.gameId,
    winner: game.getWinner(),
    rounds: game.getRound(),
    seats: engineRecord.seats.map((s) => ({
      id: s.id,
      model: seats.find((d) => d.seatId === s.id)?.model ?? 'unknown',
      role: s.role,
    })),
    players: engineRecord.players,
    nightKills: engineRecord.nightKills,
    seerChecks: engineRecord.seerChecks,
    dayVotes: engineRecord.dayVotes,
    events: engineRecord.events,
    debate: {
      debateBudgetPerDay: ledger.debateBudgetPerDay,
      nightChatBudgetPerNight: ledger.nightChatBudgetPerNight,
      backstopIterations: ledger.backstopIterations,
      messages: ledger.messages.map((m) => ({ ...m })),
      spend: JSON.parse(JSON.stringify(ledger.spend)) as Record<number, Record<number, number>>,
    },
    usage: JSON.parse(JSON.stringify(usage)) as Record<number, SeatUsage>,
    fallbacks: fallbacks.map((f) => ({ ...f })),
    attemptDiagnostics: [...attemptDiagnostics, ...ledger.diagnostics].map((d) => ({ ...d })),
    costNote,
  };
}
