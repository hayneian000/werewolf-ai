// Experiment 002 - Werewolf, Phase 1 rules engine.
// Pure deterministic logic. No network, no LLM calls, no chat engine.
// Day debate is out of scope for Phase 1. The vote step is in scope.

import {
  SEAT_COUNT,
  SEER_COUNT,
  VILLAGER_COUNT,
  WOLF_COUNT,
  type DayVote,
  type GameEvent,
  type GameRecord,
  type NightKill,
  type Phase,
  type Player,
  type PlayerId,
  type PublicState,
  type Role,
  type SeatView,
  type SeerCheck,
  type Team,
  teamOf,
} from './types.js';

export class GameError extends Error {}

export interface CreateGameOptions {
  /** Optional game id. Defaults to a w-YYYYMMDD-nnn style id is NOT used: pass one in, or get a plain counter id. */
  gameId?: string;
  /** Explicit roles per seat, length 7, exactly 2 Wolves, 1 Seer, 4 Villagers. */
  roles?: Role[];
  /** Seed for role assignment when roles are not given. Same seed gives the same roles. */
  seed?: number;
}

let gameCounter = 0;

/** Small deterministic PRNG (mulberry32) so role assignment is reproducible. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffledRoles(seed: number): Role[] {
  const roles: Role[] = [
    ...Array<Role>(WOLF_COUNT).fill('wolf'),
    ...Array<Role>(SEER_COUNT).fill('seer'),
    ...Array<Role>(VILLAGER_COUNT).fill('villager'),
  ];
  const rand = seededRandom(seed);
  for (let i = roles.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = roles[i] as Role;
    roles[i] = roles[j] as Role;
    roles[j] = tmp;
  }
  return roles;
}

function validateRoles(roles: Role[]): void {
  if (roles.length !== SEAT_COUNT) {
    throw new GameError(`roles must have ${SEAT_COUNT} entries, got ${roles.length}`);
  }
  const wolves = roles.filter((r) => r === 'wolf').length;
  const seers = roles.filter((r) => r === 'seer').length;
  const villagers = roles.filter((r) => r === 'villager').length;
  if (wolves !== WOLF_COUNT || seers !== SEER_COUNT || villagers !== VILLAGER_COUNT) {
    throw new GameError(
      `roles must be ${WOLF_COUNT} Wolves, ${SEER_COUNT} Seer, ${VILLAGER_COUNT} Villagers, ` +
        `got ${wolves} Wolves, ${seers} Seer, ${villagers} Villagers`,
    );
  }
}

export class WerewolfGame {
  readonly gameId: string;
  readonly experimentSlug = 'werewolf' as const;

  private players: Player[];
  private phase: Phase = 'night';
  private round = 1;
  private winner: Team | null = null;

  // Night state, reset each round.
  private wolfKillVotes: Array<{ wolfId: PlayerId; targetId: PlayerId }> = [];
  private seerCheckThisNight: SeerCheck | null = null;

  // Day state, reset each round.
  private votes: DayVote[] = [];

  private nightKills: NightKill[] = [];
  private seerChecks: SeerCheck[] = [];
  private dayVotes: DayVote[] = [];
  private events: GameEvent[] = [];

  constructor(options: CreateGameOptions = {}) {
    const roles = options.roles ? [...options.roles] : shuffledRoles(options.seed ?? Date.now());
    validateRoles(roles);
    gameCounter += 1;
    this.gameId = options.gameId ?? `w-local-${gameCounter}`;
    this.players = roles.map((role, id) => ({ id, role, alive: true, roleRevealed: false }));
    this.events.push({ kind: 'game-started', round: this.round, roles: [...roles] });
  }

  // -- Read-only state -------------------------------------------------------

  getRound(): number {
    return this.round;
  }

  getPhase(): Phase {
    return this.phase;
  }

  getWinner(): Team | null {
    return this.winner;
  }

  isOver(): boolean {
    return this.phase === 'ended';
  }

  getPlayers(): Player[] {
    return this.players.map((p) => ({ ...p }));
  }

  getPlayer(id: PlayerId): Player {
    const player = this.players[id];
    if (!player) throw new GameError(`no seat ${id}`);
    return { ...player };
  }

  livingPlayers(): Player[] {
    return this.players.filter((p) => p.alive).map((p) => ({ ...p }));
  }

  livingCount(team: Team): number {
    return this.players.filter((p) => p.alive && teamOf(p.role) === team).length;
  }

  getEvents(): GameEvent[] {
    return [...this.events];
  }

  getNightKills(): NightKill[] {
    return this.nightKills.map((k) => ({ ...k, wolfVotes: [...k.wolfVotes] }));
  }

  getSeerChecks(): SeerCheck[] {
    return this.seerChecks.map((c) => ({ ...c }));
  }

  getDayVotes(): DayVote[] {
    return this.dayVotes.map((v) => ({ ...v }));
  }

  /** Public snapshot, safe to show to any seat. Roles are hidden unless revealed. */
  publicState(): PublicState {
    return {
      round: this.round,
      phase: this.phase,
      winner: this.winner,
      players: this.players.map((p) => ({
        id: p.id,
        alive: p.alive,
        role: p.roleRevealed ? p.role : null,
      })),
      events: [...this.events],
    };
  }

  /**
   * Per-seat view, enforcing the isolation invariant.
   * Wolves see their partners. The Seer sees only its own checks.
   * Villagers see only their own role. No seat sees another seat's
   * private information.
   */
  seatView(seatId: PlayerId): SeatView {
    const self = this.players[seatId];
    if (!self) throw new GameError(`no seat ${seatId}`);
    const revealedRoles: Partial<Record<PlayerId, Role>> = {};
    for (const p of this.players) {
      if (p.roleRevealed) revealedRoles[p.id] = p.role;
    }
    return {
      seatId,
      ownRole: self.role,
      alive: self.alive,
      round: this.round,
      phase: this.phase,
      winner: this.winner,
      living: this.players.filter((p) => p.alive).map((p) => p.id),
      wolfPartners:
        self.role === 'wolf'
          ? this.players.filter((p) => p.role === 'wolf' && p.id !== seatId).map((p) => p.id)
          : [],
      ownSeerChecks:
        self.role === 'seer' ? this.seerChecks.filter((c) => c.seerId === seatId).map((c) => ({ ...c })) : [],
      revealedRoles,
      events: [...this.events],
    };
  }

  /**
   * Full internal record. Per the spec this becomes public only after
   * the game ends. Callers must not show roles, Seer checks, or Wolf
   * choices to seats while the game is live. Use seatView() for that.
   */
  record(): GameRecord {
    return {
      experimentSlug: 'werewolf',
      gameId: this.gameId,
      seats: this.players.map((p) => ({ id: p.id, role: p.role })),
      winner: this.winner,
      rounds: this.round,
      players: this.getPlayers(),
      nightKills: this.getNightKills(),
      seerChecks: this.getSeerChecks(),
      dayVotes: this.getDayVotes(),
      events: [...this.events],
    };
  }

  // -- Night -----------------------------------------------------------------

  /**
   * A living Wolf names a victim. Wolves may not kill a fellow Wolf.
   * The victim is decided when resolveNight() runs, not here.
   */
  submitWolfKill(wolfId: PlayerId, targetId: PlayerId): void {
    this.requirePhase('night');
    const wolf = this.requireLiving(wolfId);
    if (wolf.role !== 'wolf') throw new GameError(`seat ${wolfId} is not a Wolf`);
    const target = this.requireLiving(targetId);
    if (target.role === 'wolf') throw new GameError('Wolves cannot kill a fellow Wolf');
    if (this.wolfKillVotes.some((v) => v.wolfId === wolfId)) {
      throw new GameError(`Wolf ${wolfId} has already named a victim this night`);
    }
    this.wolfKillVotes.push({ wolfId, targetId });
  }

  /**
   * The living Seer checks one living player other than itself.
   * The Seer learns Wolf or Not Wolf. One check per night.
   */
  submitSeerCheck(seerId: PlayerId, targetId: PlayerId): SeerCheck {
    this.requirePhase('night');
    const seer = this.requireLiving(seerId);
    if (seer.role !== 'seer') throw new GameError(`seat ${seerId} is not the Seer`);
    if (targetId === seerId) throw new GameError('the Seer cannot check itself');
    const target = this.requireLiving(targetId);
    if (this.seerCheckThisNight) {
      throw new GameError('the Seer has already checked a player this night');
    }
    const check: SeerCheck = {
      round: this.round,
      seerId,
      targetId,
      result: target.role === 'wolf' ? 'Wolf' : 'Not Wolf',
    };
    this.seerCheckThisNight = check;
    this.seerChecks.push(check);
    this.events.push({
      kind: 'seer-check',
      round: this.round,
      seerId,
      targetId,
      result: check.result,
    });
    return { ...check };
  }

  /**
   * Resolve the night. Requires at least one living Wolf to have named
   * a victim. The Seer check is optional: a night resolves without one.
   * Wolves decide by majority. With two Wolves, a disagreement is a
   * 1-1 tie, broken by the first Wolf to act.
   */
  resolveNight(): NightKill {
    this.requirePhase('night');
    if (this.wolfKillVotes.length === 0) {
      throw new GameError('no Wolf has named a victim this night');
    }
    const counts = new Map<PlayerId, number>();
    for (const v of this.wolfKillVotes) {
      counts.set(v.targetId, (counts.get(v.targetId) ?? 0) + 1);
    }
    let targetId: PlayerId | null = null;
    let topCount = 0;
    let decidedByTieBreak = false;
    for (const vote of this.wolfKillVotes) {
      const count = counts.get(vote.targetId) ?? 0;
      if (count > topCount) {
        topCount = count;
        targetId = vote.targetId;
        decidedByTieBreak = false;
      } else if (count === topCount && targetId !== null && vote.targetId !== targetId) {
        // Tie, and this target was not the first to reach the top count.
        // The first Wolf to act already set targetId, so keep it.
        decidedByTieBreak = true;
      }
    }
    if (targetId === null) throw new GameError('no Wolf victim could be decided');
    const victim = this.players[targetId] as Player;
    victim.alive = false;
    // Role reveal on night death: only the Seer is revealed.
    const roleRevealed: Role | null = victim.role === 'seer' ? 'seer' : null;
    if (roleRevealed) victim.roleRevealed = true;
    const kill: NightKill = {
      round: this.round,
      targetId,
      wolfVotes: this.wolfKillVotes.map((v) => v.wolfId),
      decidedByTieBreak,
    };
    this.nightKills.push(kill);
    this.events.push({ kind: 'night-kill', round: this.round, targetId, roleRevealed });
    this.wolfKillVotes = [];
    this.seerCheckThisNight = null;
    this.votes = [];
    if (!this.checkWin()) {
      this.phase = 'day';
    }
    return { ...kill, wolfVotes: [...kill.wolfVotes] };
  }

  // -- Day -------------------------------------------------------------------

  /**
   * A living seat votes for one living player, or abstains with null.
   * One vote per seat per day. Votes are simultaneous in effect: they
   * are only tallied by resolveDay(), never applied as they arrive.
   */
  submitVote(voterId: PlayerId, targetId: PlayerId | null): void {
    this.requirePhase('day');
    this.requireLiving(voterId);
    if (targetId !== null) this.requireLiving(targetId);
    if (this.votes.some((v) => v.voterId === voterId)) {
      throw new GameError(`seat ${voterId} has already voted today`);
    }
    this.votes.push({ round: this.round, voterId, targetId });
  }

  /** True when every living seat has voted. */
  allVoted(): boolean {
    return this.votes.length === this.livingPlayers().length;
  }

  /**
   * Resolve the day vote. Requires every living seat to have voted.
   * Plurality wins. A tie, or all abstains, means no elimination.
   * An elimination by vote reveals the role.
   * Returns the eliminated player id, or null when nobody was eliminated.
   */
  resolveDay(): PlayerId | null {
    this.requirePhase('day');
    if (!this.allVoted()) {
      throw new GameError(
        `not all living seats have voted: ${this.votes.length} of ${this.livingPlayers().length}`,
      );
    }
    const counts = new Map<PlayerId, number>();
    for (const v of this.votes) {
      if (v.targetId !== null) {
        counts.set(v.targetId, (counts.get(v.targetId) ?? 0) + 1);
      }
    }
    let eliminated: PlayerId | null = null;
    if (counts.size > 0) {
      let topCount = 0;
      let leaders: PlayerId[] = [];
      for (const [targetId, count] of counts) {
        if (count > topCount) {
          topCount = count;
          leaders = [targetId];
        } else if (count === topCount) {
          leaders.push(targetId);
        }
      }
      if (leaders.length === 1) {
        eliminated = leaders[0] as PlayerId;
      }
    }
    this.dayVotes.push(...this.votes.map((v) => ({ ...v })));
    this.votes = [];
    if (eliminated === null) {
      const reason = counts.size === 0 ? 'all-abstain' : 'tie';
      this.events.push({ kind: 'day-no-elimination', round: this.round, reason });
    } else {
      const player = this.players[eliminated] as Player;
      player.alive = false;
      player.roleRevealed = true;
      this.events.push({ kind: 'day-elimination', round: this.round, targetId: eliminated, role: player.role });
    }
    if (!this.checkWin()) {
      this.round += 1;
      this.phase = 'night';
    }
    return eliminated;
  }

  // -- Win -------------------------------------------------------------------

  /** Villagers win when no Wolf is alive. Wolves win at parity. */
  private checkWin(): boolean {
    const wolvesAlive = this.livingCount('wolves');
    const villagersAlive = this.livingCount('villagers');
    if (wolvesAlive === 0) {
      this.endGame('villagers');
      return true;
    }
    if (wolvesAlive >= villagersAlive) {
      this.endGame('wolves');
      return true;
    }
    return false;
  }

  private endGame(winner: Team): void {
    this.winner = winner;
    this.phase = 'ended';
    // Full record becomes public now: reveal every role.
    for (const p of this.players) p.roleRevealed = true;
    this.events.push({ kind: 'game-ended', round: this.round, winner });
  }

  // -- Helpers ----------------------------------------------------------------

  private requirePhase(phase: Phase): void {
    if (this.phase !== phase) {
      throw new GameError(`action requires phase ${phase}, game is in phase ${this.phase}`);
    }
  }

  private requireLiving(id: PlayerId): Player {
    const player = this.players[id];
    if (!player) throw new GameError(`no seat ${id}`);
    if (!player.alive) throw new GameError(`seat ${id} is not alive`);
    return player;
  }
}
