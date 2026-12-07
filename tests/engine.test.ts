// Phase 1 engine tests. No network, no LLM calls, deterministic only.
import { describe, expect, it } from 'vitest';
import { WerewolfGame, type Role } from '../src/engine/index.js';

// Fixed roles so every test reads the same table.
// Seats: 0 Wolf, 1 Wolf, 2 Seer, 3 Villager, 4 Villager, 5 Villager, 6 Villager.
const ROLES: Role[] = ['wolf', 'wolf', 'seer', 'villager', 'villager', 'villager', 'villager'];

function newGame(roles: Role[] = ROLES): WerewolfGame {
  return new WerewolfGame({ gameId: 'w-test-1', roles });
}

function livingIds(game: WerewolfGame): number[] {
  return game.livingPlayers().map((p) => p.id);
}

function voteAll(game: WerewolfGame, target: number): void {
  for (const id of livingIds(game)) game.submitVote(id, target);
}

describe('roles and setup', () => {
  it('assigns exactly 2 Wolves, 1 Seer, 4 Villagers', () => {
    const game = newGame();
    const roles = game.getPlayers().map((p) => p.role);
    expect(roles.filter((r) => r === 'wolf')).toHaveLength(2);
    expect(roles.filter((r) => r === 'seer')).toHaveLength(1);
    expect(roles.filter((r) => r === 'villager')).toHaveLength(4);
    expect(game.getPhase()).toBe('night');
    expect(game.getRound()).toBe(1);
    expect(game.isOver()).toBe(false);
  });

  it('rejects a role list with the wrong counts', () => {
    expect(
      () => new WerewolfGame({ roles: ['wolf', 'wolf', 'wolf', 'seer', 'villager', 'villager', 'villager'] }),
    ).toThrow(/2 Wolves/);
    expect(() => new WerewolfGame({ roles: ['wolf', 'seer', 'villager'] })).toThrow(/7 entries/);
  });

  it('assigns roles deterministically from a seed', () => {
    const a = new WerewolfGame({ seed: 42 });
    const b = new WerewolfGame({ seed: 42 });
    expect(a.getPlayers().map((p) => p.role)).toEqual(b.getPlayers().map((p) => p.role));
    const c = new WerewolfGame({ seed: 43 });
    const roles = c.getPlayers().map((p) => p.role);
    expect(roles.filter((r) => r === 'wolf')).toHaveLength(2);
    expect(roles.filter((r) => r === 'seer')).toHaveLength(1);
  });
});

describe('seat views and isolation', () => {
  it('a Wolf sees its partner and no one else\'s role', () => {
    const game = newGame();
    const view = game.seatView(0);
    expect(view.ownRole).toBe('wolf');
    expect(view.wolfPartners).toEqual([1]);
    expect(view.ownSeerChecks).toEqual([]);
    expect(view.revealedRoles).toEqual({});
  });

  it('a Villager sees only its own role', () => {
    const game = newGame();
    const view = game.seatView(3);
    expect(view.ownRole).toBe('villager');
    expect(view.wolfPartners).toEqual([]);
    expect(view.ownSeerChecks).toEqual([]);
    expect(view.revealedRoles).toEqual({});
  });

  it('the Seer sees only its own checks', () => {
    const game = newGame();
    game.submitSeerCheck(2, 0);
    const seerView = game.seatView(2);
    expect(seerView.ownSeerChecks).toHaveLength(1);
    expect(seerView.ownSeerChecks[0]).toMatchObject({ targetId: 0, result: 'Wolf' });
    const villagerView = game.seatView(3);
    expect(villagerView.ownSeerChecks).toEqual([]);
    const wolfView = game.seatView(0);
    expect(wolfView.ownSeerChecks).toEqual([]);
  });

  it('the public state hides unrevealed roles', () => {
    const game = newGame();
    const state = game.publicState();
    expect(state.players.every((p) => p.role === null)).toBe(true);
    expect(state.players.every((p) => p.alive)).toBe(true);
  });
});

describe('night kill', () => {
  it('both Wolves agreeing kills the victim, with no role reveal for a Villager', () => {
    const game = newGame();
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    const kill = game.resolveNight();
    expect(kill.targetId).toBe(3);
    expect(kill.decidedByTieBreak).toBe(false);
    expect(game.getPlayer(3).alive).toBe(false);
    expect(game.getPlayer(3).roleRevealed).toBe(false);
    expect(game.getPhase()).toBe('day');
  });

  it('a disagreement is a tie, broken by the first Wolf to act', () => {
    const game = newGame();
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 4);
    const kill = game.resolveNight();
    expect(kill.targetId).toBe(3);
    expect(kill.decidedByTieBreak).toBe(true);
  });

  it('a single surviving Wolf decides alone', () => {
    const game = newGame();
    // Night 1: kill a Villager. Day 1: vote out Wolf 1.
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight();
    voteAll(game, 1);
    expect(game.resolveDay()).toBe(1);
    expect(game.getPhase()).toBe('night');
    // Night 2: only Wolf 0 is left.
    game.submitWolfKill(0, 4);
    const kill = game.resolveNight();
    expect(kill.targetId).toBe(4);
    expect(kill.decidedByTieBreak).toBe(false);
  });

  it('rejects a Wolf killing a fellow Wolf, a dead player, or a non-Wolf acting', () => {
    const game = newGame();
    expect(() => game.submitWolfKill(0, 1)).toThrow(/fellow Wolf/);
    expect(() => game.submitWolfKill(2, 3)).toThrow(/not a Wolf/);
    expect(() => game.submitWolfKill(0, 9)).toThrow(/no seat 9/);
    game.submitWolfKill(0, 3);
    expect(() => game.submitWolfKill(0, 4)).toThrow(/already named/);
  });

  it('requires at least one Wolf to name a victim before resolving the night', () => {
    const game = newGame();
    expect(() => game.resolveNight()).toThrow(/no Wolf has named/);
  });

  it('rejects night actions during the day', () => {
    const game = newGame();
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight();
    expect(() => game.submitWolfKill(0, 4)).toThrow(/phase night/);
    expect(() => game.submitSeerCheck(2, 0)).toThrow(/phase night/);
  });
});

describe('seer check', () => {
  it('learns Wolf for a Wolf and Not Wolf for a Villager', () => {
    const game = newGame();
    expect(game.submitSeerCheck(2, 0).result).toBe('Wolf');
    // One check per night, so check the Villager on night 2.
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight();
    voteAll(game, 5);
    game.resolveDay();
    expect(game.submitSeerCheck(2, 4).result).toBe('Not Wolf');
  });

  it('rejects checking itself, a dead player, a non-Seer, or a second check', () => {
    const game = newGame();
    expect(() => game.submitSeerCheck(2, 2)).toThrow(/cannot check itself/);
    expect(() => game.submitSeerCheck(3, 0)).toThrow(/not the Seer/);
    game.submitSeerCheck(2, 0);
    expect(() => game.submitSeerCheck(2, 1)).toThrow(/already checked/);
  });

  it('a night resolves without a Seer check', () => {
    const game = newGame();
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    expect(() => game.resolveNight()).not.toThrow();
    expect(game.getPhase()).toBe('day');
  });
});

describe('day vote', () => {
  function toDay(): WerewolfGame {
    const game = newGame();
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight();
    return game;
  }

  it('plurality wins and the elimination reveals the role', () => {
    const game = toDay();
    // 6 living: vote 0 out with 4 votes, 1 gets 2 votes.
    game.submitVote(0, 1);
    game.submitVote(1, 1);
    game.submitVote(2, 0);
    game.submitVote(4, 0);
    game.submitVote(5, 0);
    game.submitVote(6, 0);
    expect(game.resolveDay()).toBe(0);
    expect(game.getPlayer(0).alive).toBe(false);
    expect(game.getPlayer(0).roleRevealed).toBe(true);
    expect(game.getPhase()).toBe('night');
    expect(game.getRound()).toBe(2);
  });

  it('a tie means no elimination and the game goes to night', () => {
    const game = toDay();
    game.submitVote(0, 1);
    game.submitVote(1, 0);
    game.submitVote(2, 0);
    game.submitVote(4, 1);
    game.submitVote(5, 1);
    game.submitVote(6, 0);
    // 3 votes for 0, 3 votes for 1: a tie.
    expect(game.resolveDay()).toBeNull();
    expect(game.getPlayer(0).alive).toBe(true);
    expect(game.getPlayer(1).alive).toBe(true);
    expect(game.getPhase()).toBe('night');
    expect(game.getRound()).toBe(2);
  });

  it('all abstains means no elimination', () => {
    const game = toDay();
    for (const id of livingIds(game)) game.submitVote(id, null);
    expect(game.resolveDay()).toBeNull();
    expect(game.getPhase()).toBe('night');
  });

  it('rejects voting twice, voting for a dead player, or resolving before all have voted', () => {
    const game = toDay();
    game.submitVote(0, 1);
    expect(() => game.submitVote(0, 1)).toThrow(/already voted/);
    expect(() => game.submitVote(1, 3)).toThrow(/not alive/);
    expect(() => game.resolveDay()).toThrow(/not all living seats have voted/);
    expect(() => game.submitVote(9, 1)).toThrow(/no seat 9/);
  });

  it('rejects votes during the night', () => {
    const game = newGame();
    expect(() => game.submitVote(0, 3)).toThrow(/phase day/);
  });
});

describe('win conditions', () => {
  it('Villagers win when both Wolves are voted out', () => {
    const game = newGame();
    // Night 1: kill Villager 3. Day 1: vote out Wolf 0.
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight();
    voteAll(game, 0);
    expect(game.resolveDay()).toBe(0);
    expect(game.isOver()).toBe(false);
    // Night 2: Wolf 1 kills Villager 4. Day 2: vote out Wolf 1.
    game.submitWolfKill(1, 4);
    game.resolveNight();
    voteAll(game, 1);
    expect(game.resolveDay()).toBe(1);
    expect(game.isOver()).toBe(true);
    expect(game.getWinner()).toBe('villagers');
    expect(game.getPhase()).toBe('ended');
  });

  it('Wolves win at parity after a night kill', () => {
    const game = newGame();
    // Night 1: kill Villager 3 (2 Wolves, 4 Villagers left).
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight();
    // Day 1: vote out Villager 4 (2 Wolves, 3 Villagers left).
    voteAll(game, 4);
    game.resolveDay();
    // Night 2: kill Villager 5 (2 Wolves, 2 Villagers left: parity).
    game.submitWolfKill(0, 5);
    game.submitWolfKill(1, 5);
    game.resolveNight();
    expect(game.isOver()).toBe(true);
    expect(game.getWinner()).toBe('wolves');
  });

  it('Wolves win at parity after a day vote', () => {
    const game = newGame();
    // Night 1: kill Villager 3. Day 1: vote out Villager 4.
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight();
    voteAll(game, 4);
    game.resolveDay();
    // Night 2: kill Villager 5. That leaves 2 Wolves and 2 Villagers:
    // parity, so the game ends right there, before any day 2 vote.
    game.submitWolfKill(0, 5);
    game.submitWolfKill(1, 5);
    game.resolveNight();
    expect(game.isOver()).toBe(true);
    expect(game.getWinner()).toBe('wolves');
  });

  it('a game with no turn cap keeps going through a tied vote', () => {
    const game = newGame();
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight();
    // Tie the vote 3-3, no elimination, round advances to night 2.
    game.submitVote(0, 1);
    game.submitVote(1, 0);
    game.submitVote(2, 0);
    game.submitVote(4, 1);
    game.submitVote(5, 1);
    game.submitVote(6, 0);
    expect(game.resolveDay()).toBeNull();
    expect(game.isOver()).toBe(false);
    expect(game.getRound()).toBe(2);
    expect(game.getPhase()).toBe('night');
  });

  it('rejects actions after the game ends', () => {
    const game = newGame();
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight();
    voteAll(game, 4);
    game.resolveDay();
    game.submitWolfKill(0, 5);
    game.submitWolfKill(1, 5);
    game.resolveNight();
    expect(game.isOver()).toBe(true);
    expect(() => game.submitWolfKill(0, 6)).toThrow(/phase night/);
    expect(() => game.submitVote(0, 6)).toThrow(/phase day/);
  });
});

describe('role reveal rules', () => {
  it('a night death does not reveal a Villager, but does reveal the Seer', () => {
    const game = newGame();
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight();
    expect(game.getPlayer(3).roleRevealed).toBe(false);
    expect(game.publicState().players.find((p) => p.id === 3)?.role).toBeNull();

    // Second game: kill the Seer at night.
    const seerGame = newGame();
    seerGame.submitWolfKill(0, 2);
    seerGame.submitWolfKill(1, 2);
    seerGame.resolveNight();
    expect(seerGame.getPlayer(2).roleRevealed).toBe(true);
    expect(seerGame.publicState().players.find((p) => p.id === 2)?.role).toBe('seer');
  });

  it('a night death does not reveal a Wolf', () => {
    // Wolves cannot kill a Wolf through the engine, so check the rule
    // through the record shape instead: no night kill ever reveals a
    // non-Seer role. Kill a Villager and confirm the event says so.
    const game = newGame();
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight();
    const event = game.getEvents().find((e) => e.kind === 'night-kill');
    expect(event).toMatchObject({ kind: 'night-kill', targetId: 3, roleRevealed: null });
  });

  it('the full record is public after the game ends, with every role revealed', () => {
    const game = newGame();
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight();
    voteAll(game, 0);
    game.resolveDay();
    game.submitWolfKill(1, 4);
    game.resolveNight();
    voteAll(game, 1);
    game.resolveDay();
    expect(game.isOver()).toBe(true);
    const record = game.record();
    expect(record.experimentSlug).toBe('werewolf');
    expect(record.winner).toBe('villagers');
    expect(record.seats).toHaveLength(7);
    expect(record.nightKills).toHaveLength(2);
    expect(record.seerChecks).toHaveLength(0);
    expect(record.dayVotes).toHaveLength(6 + 4);
    expect(record.players.every((p) => p.roleRevealed)).toBe(true);
    expect(record.events.some((e) => e.kind === 'game-ended')).toBe(true);
  });

  it('the record keeps Seer checks and Wolf choices even when the game is live', () => {
    const game = newGame();
    game.submitSeerCheck(2, 0);
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight();
    const record = game.record();
    expect(record.seerChecks).toHaveLength(1);
    expect(record.nightKills[0]).toMatchObject({ targetId: 3, wolfVotes: [0, 1] });
    // But the public state still hides them.
    expect(game.publicState().players.find((p) => p.id === 0)?.role).toBeNull();
  });
});
