// Werewolf rules engine for the playable demo.
// Ported from hayneian000/werewolf-ai (src/engine/game.ts and types.ts),
// converted to plain JS so the headless simulation can import it directly
// with node, no TS runner needed. Rules are unchanged from the source:
// 7 seats, 2 Wolves, 1 Seer, 4 Villagers. Night kills do not reveal the
// role, except a dead Seer is revealed. Day vote is simultaneous plurality,
// a tie means no elimination, and vote eliminations reveal the role.
// Villagers win when all Wolves are out. Wolves win at parity.

export const SEAT_COUNT = 7;
export const WOLF_COUNT = 2;
export const SEER_COUNT = 1;
export const VILLAGER_COUNT = 4;

export function teamOf(role) {
  return role === 'wolf' ? 'wolves' : 'villagers';
}

export class GameError extends Error {}

/** Small deterministic PRNG (mulberry32) so games are reproducible by seed. */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffledRoles(rand) {
  const roles = [
    ...Array(WOLF_COUNT).fill('wolf'),
    ...Array(SEER_COUNT).fill('seer'),
    ...Array(VILLAGER_COUNT).fill('villager'),
  ];
  for (let i = roles.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = roles[i];
    roles[i] = roles[j];
    roles[j] = tmp;
  }
  return roles;
}

function validateRoles(roles) {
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
  constructor(options = {}) {
    const rand = options.rand || seededRandom(options.seed ?? Date.now());
    const roles = options.roles ? [...options.roles] : shuffledRoles(rand);
    validateRoles(roles);
    this.gameId = options.gameId ?? 'w-demo';
    this.experimentSlug = 'werewolf';
    this.players = roles.map((role, id) => ({ id, role, alive: true, roleRevealed: false }));
    this.phase = 'night';
    this.round = 1;
    this.winner = null;
    this.wolfKillVotes = [];
    this.seerCheckThisNight = null;
    this.votes = [];
    this.nightKills = [];
    this.seerChecks = [];
    this.dayVotes = [];
    this.events = [{ kind: 'game-started', round: this.round, roles: [...roles] }];
  }

  getRound() { return this.round; }
  getPhase() { return this.phase; }
  getWinner() { return this.winner; }
  isOver() { return this.phase === 'ended'; }
  getPlayers() { return this.players.map((p) => ({ ...p })); }

  getPlayer(id) {
    const player = this.players[id];
    if (!player) throw new GameError(`no seat ${id}`);
    return { ...player };
  }

  livingPlayers() {
    return this.players.filter((p) => p.alive).map((p) => ({ ...p }));
  }

  livingCount(team) {
    return this.players.filter((p) => p.alive && teamOf(p.role) === team).length;
  }

  getEvents() { return [...this.events]; }
  getNightKills() { return this.nightKills.map((k) => ({ ...k, wolfVotes: [...k.wolfVotes] })); }
  getSeerChecks() { return this.seerChecks.map((c) => ({ ...c })); }
  getDayVotes() { return this.dayVotes.map((v) => ({ ...v })); }

  /** Public snapshot, safe to show to any seat. Roles hidden unless revealed. */
  publicState() {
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
   * Per-seat view, enforcing the isolation invariant. Wolves see their
   * partners. The Seer sees only its own checks. Villagers see only their
   * own role.
   */
  seatView(seatId) {
    const self = this.players[seatId];
    if (!self) throw new GameError(`no seat ${seatId}`);
    const revealedRoles = {};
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

  /** Full internal record. Public only after the game ends. */
  record() {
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

  submitWolfKill(wolfId, targetId) {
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

  submitSeerCheck(seerId, targetId) {
    this.requirePhase('night');
    const seer = this.requireLiving(seerId);
    if (seer.role !== 'seer') throw new GameError(`seat ${seerId} is not the Seer`);
    if (targetId === seerId) throw new GameError('the Seer cannot check itself');
    const target = this.requireLiving(targetId);
    if (this.seerCheckThisNight) {
      throw new GameError('the Seer has already checked a player this night');
    }
    const check = {
      round: this.round,
      seerId,
      targetId,
      result: target.role === 'wolf' ? 'Wolf' : 'Not Wolf',
    };
    this.seerCheckThisNight = check;
    this.seerChecks.push(check);
    this.events.push({ kind: 'seer-check', round: this.round, seerId, targetId, result: check.result });
    return { ...check };
  }

  /**
   * Resolve the night. Wolves decide by majority; with two Wolves a
   * disagreement is a 1-1 tie broken by the first Wolf to act.
   */
  resolveNight() {
    this.requirePhase('night');
    if (this.wolfKillVotes.length === 0) {
      throw new GameError('no Wolf has named a victim this night');
    }
    const counts = new Map();
    for (const v of this.wolfKillVotes) {
      counts.set(v.targetId, (counts.get(v.targetId) ?? 0) + 1);
    }
    let targetId = null;
    let topCount = 0;
    let decidedByTieBreak = false;
    for (const vote of this.wolfKillVotes) {
      const count = counts.get(vote.targetId) ?? 0;
      if (count > topCount) {
        topCount = count;
        targetId = vote.targetId;
        decidedByTieBreak = false;
      } else if (count === topCount && targetId !== null && vote.targetId !== targetId) {
        decidedByTieBreak = true;
      }
    }
    if (targetId === null) throw new GameError('no Wolf victim could be decided');
    const victim = this.players[targetId];
    victim.alive = false;
    const roleRevealed = victim.role === 'seer' ? 'seer' : null;
    if (roleRevealed) victim.roleRevealed = true;
    const kill = {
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

  submitVote(voterId, targetId) {
    this.requirePhase('day');
    this.requireLiving(voterId);
    if (targetId !== null) this.requireLiving(targetId);
    if (this.votes.some((v) => v.voterId === voterId)) {
      throw new GameError(`seat ${voterId} has already voted today`);
    }
    this.votes.push({ round: this.round, voterId, targetId });
  }

  allVoted() {
    return this.votes.length === this.livingPlayers().length;
  }

  /**
   * Resolve the day vote. Plurality wins. A tie, or all abstains, means no
   * elimination. An elimination by vote reveals the role.
   */
  resolveDay() {
    this.requirePhase('day');
    if (!this.allVoted()) {
      throw new GameError(
        `not all living seats have voted: ${this.votes.length} of ${this.livingPlayers().length}`,
      );
    }
    const counts = new Map();
    for (const v of this.votes) {
      if (v.targetId !== null) {
        counts.set(v.targetId, (counts.get(v.targetId) ?? 0) + 1);
      }
    }
    let eliminated = null;
    if (counts.size > 0) {
      let topCount = 0;
      let leaders = [];
      for (const [targetId, count] of counts) {
        if (count > topCount) {
          topCount = count;
          leaders = [targetId];
        } else if (count === topCount) {
          leaders.push(targetId);
        }
      }
      if (leaders.length === 1) {
        eliminated = leaders[0];
      }
    }
    this.dayVotes.push(...this.votes.map((v) => ({ ...v })));
    this.votes = [];
    if (eliminated === null) {
      const reason = counts.size === 0 ? 'all-abstain' : 'tie';
      this.events.push({ kind: 'day-no-elimination', round: this.round, reason });
    } else {
      const player = this.players[eliminated];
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

  checkWin() {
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

  endGame(winner) {
    this.winner = winner;
    this.phase = 'ended';
    for (const p of this.players) p.roleRevealed = true;
    this.events.push({ kind: 'game-ended', round: this.round, winner });
  }

  requirePhase(phase) {
    if (this.phase !== phase) {
      throw new GameError(`action requires phase ${phase}, game is in phase ${this.phase}`);
    }
  }

  requireLiving(id) {
    const player = this.players[id];
    if (!player) throw new GameError(`no seat ${id}`);
    if (!player.alive) throw new GameError(`seat ${id} is not alive`);
    return player;
  }
}
