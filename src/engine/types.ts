// Experiment 002 - Werewolf, Phase 1 rules engine.
// Pure deterministic types. No network, no LLM calls, no chat engine yet.

export type Role = 'wolf' | 'seer' | 'villager';
export type Team = 'wolves' | 'villagers';
export type Phase = 'night' | 'day' | 'ended';

/** Seat index, 0 to 6 in v1. */
export type PlayerId = number;

/** A seat in the game. */
export interface Player {
  id: PlayerId;
  role: Role;
  alive: boolean;
  /** True once this player's role has been revealed to the table. */
  roleRevealed: boolean;
}

/** One Seer check, private to the Seer until the Seer reveals it by day. */
export interface SeerCheck {
  round: number;
  seerId: PlayerId;
  targetId: PlayerId;
  /** Result the Seer learns: Wolf, or Not Wolf. */
  result: 'Wolf' | 'Not Wolf';
}

/** One night kill, as chosen by the Wolves. */
export interface NightKill {
  round: number;
  targetId: PlayerId;
  /** Wolf ids in the order they submitted, for the tie-break rule. */
  wolfVotes: PlayerId[];
  /** True when the two Wolves disagreed and the first to act decided it. */
  decidedByTieBreak: boolean;
}

/** One day vote, as submitted by a living seat. Null is an abstain. */
export interface DayVote {
  round: number;
  voterId: PlayerId;
  targetId: PlayerId | null;
}

export type GameEvent =
  | { kind: 'game-started'; round: number; roles: Role[] }
  | { kind: 'night-kill'; round: number; targetId: PlayerId; roleRevealed: Role | null }
  | { kind: 'seer-check'; round: number; seerId: PlayerId; targetId: PlayerId; result: 'Wolf' | 'Not Wolf' }
  | { kind: 'day-elimination'; round: number; targetId: PlayerId; role: Role }
  | { kind: 'day-no-elimination'; round: number; reason: 'tie' | 'all-abstain' }
  | { kind: 'game-ended'; round: number; winner: Team };

/** Public snapshot of the game, safe to show to any seat. */
export interface PublicState {
  round: number;
  phase: Phase;
  winner: Team | null;
  players: Array<{ id: PlayerId; alive: boolean; role: Role | null }>;
  events: GameEvent[];
}

/**
 * Per-seat view. This enforces the isolation invariant from the spec:
 * a seat sees only its own role, its own private information, and public
 * information. The driver must use this view when building prompts.
 */
export interface SeatView {
  seatId: PlayerId;
  ownRole: Role;
  alive: boolean;
  round: number;
  phase: Phase;
  winner: Team | null;
  /** Living seat ids. */
  living: PlayerId[];
  /** Wolf partners, only for a Wolf seat. Empty for everyone else. */
  wolfPartners: PlayerId[];
  /** This seat's own Seer checks, only for the Seer seat. */
  ownSeerChecks: SeerCheck[];
  /** Publicly revealed roles: player id to role, for revealed players only. */
  revealedRoles: Partial<Record<PlayerId, Role>>;
  events: GameEvent[];
}

/** Full internal record, public only after the game ends. */
export interface GameRecord {
  experimentSlug: 'werewolf';
  gameId: string;
  seats: Array<{ id: PlayerId; role: Role }>;
  winner: Team | null;
  rounds: number;
  players: Player[];
  nightKills: NightKill[];
  seerChecks: SeerCheck[];
  dayVotes: DayVote[];
  events: GameEvent[];
}

export const SEAT_COUNT = 7;
export const WOLF_COUNT = 2;
export const SEER_COUNT = 1;
export const VILLAGER_COUNT = 4;

export function teamOf(role: Role): Team {
  return role === 'wolf' ? 'wolves' : 'villagers';
}
