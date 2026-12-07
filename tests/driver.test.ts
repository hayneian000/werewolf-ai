// Phase 2 driver tests. Mock provider only: no network, no live LLM calls,
// deterministic only.
import { describe, expect, it } from 'vitest';
import { WerewolfGame, type Role } from '../src/engine/index.js';
import { WerewolfAgent } from '../src/agents/agent.js';
import { runGame, MaxRoundsExceeded, type DriverSeat } from '../src/agents/driver.js';
import { MockProvider, defaultMockHandler, type MockHandler } from '../src/agents/mock.js';

// Fixed roles so every test reads the same table.
// Seats: 0 Wolf, 1 Wolf, 2 Seer, 3 Villager, 4 Villager, 5 Villager, 6 Villager.
const ROLES: Role[] = ['wolf', 'wolf', 'seer', 'villager', 'villager', 'villager', 'villager'];

function makeSeats(handlers: Partial<Record<number, MockHandler>> = {}): DriverSeat[] {
  return ROLES.map((_, seatId) => ({
    seatId,
    model: `mock-${seatId}`,
    agent: new WerewolfAgent({
      seatId,
      provider: new MockProvider(handlers[seatId] ?? defaultMockHandler),
      model: `mock-${seatId}`,
      getApiKey: () => 'mock-key',
    }),
  }));
}

/** Handler that votes for one fixed target whenever a vote is offered,
 *  and behaves like the default mock otherwise. */
function voteFor(target: number): MockHandler {
  return (req) => {
    const offered = new Set(req.tools.map((t) => t.name));
    if (offered.has('vote_player')) {
      return {
        text: `I vote for seat ${target}.`,
        toolCalls: [{ id: `vote-${target}`, name: 'vote_player', arguments: { target_id: target } }],
        usage: { inputTokens: 100, outputTokens: 20 },
        stopReason: 'tool_calls',
      };
    }
    return defaultMockHandler(req);
  };
}

/** Handler that returns no tool calls at all, for every act. */
const silentHandler: MockHandler = () => ({
  text: '',
  toolCalls: [],
  usage: { inputTokens: 100, outputTokens: 20 },
  stopReason: 'stop',
});

describe('full mock game', () => {
  it('completes a game with the default mock, Villagers win in 2 rounds', async () => {
    const game = new WerewolfGame({ gameId: 'w-driver-1', roles: ROLES });
    const result = await runGame(game, makeSeats());
    expect(game.isOver()).toBe(true);
    expect(game.getWinner()).toBe('villagers');
    expect(result.rounds).toBe(2);
    expect(result.fallbacks).toEqual([]);
    // Night 1: Wolves kill the lowest living non-Wolf, the Seer (seat 2).
    // Night 2: the lone Wolf kills Villager 3.
    expect(result.record.nightKills).toHaveLength(2);
    expect(result.record.nightKills[0]).toMatchObject({ round: 1, targetId: 2 });
    expect(result.record.nightKills[1]).toMatchObject({ round: 2, targetId: 3 });
    // Day 1: Wolf 0 voted out. Day 2: Wolf 1 voted out.
    expect(result.record.dayVotes.filter((v) => v.round === 1)).toHaveLength(6);
    expect(result.record.dayVotes.filter((v) => v.round === 2)).toHaveLength(4);
    // The Seer checked Wolf 0 on night 1, before the kill resolved that night.
    expect(result.record.seerChecks).toHaveLength(1);
    expect(result.record.seerChecks[0]).toMatchObject({ round: 1, seerId: 2, targetId: 0, result: 'Wolf' });
  });

  it('records debate and Wolf chat, usage, and the mock cost note', async () => {
    const game = new WerewolfGame({ gameId: 'w-driver-2', roles: ROLES });
    const result = await runGame(game, makeSeats());
    expect(result.record.experimentSlug).toBe('werewolf');
    expect(result.record.gameId).toBe('w-driver-2');
    expect(result.record.winner).toBe('villagers');
    expect(result.record.seats).toHaveLength(7);
    expect(result.record.seats[0]).toMatchObject({ id: 0, model: 'mock-0', role: 'wolf' });
    // Day debate: 6 messages on day 1, 4 on day 2. Wolf chat: 2 on night 1, 1 on night 2.
    const publicMessages = result.record.debate.messages.filter((m) => m.channel === 'public');
    const wolfMessages = result.record.debate.messages.filter((m) => m.channel === 'wolves');
    expect(publicMessages).toHaveLength(10);
    expect(wolfMessages).toHaveLength(3);
    // Every seat called the provider, spent mock tokens, and cost nothing.
    for (let seatId = 0; seatId < 7; seatId++) {
      const usage = result.usage[seatId] as NonNullable<(typeof result.usage)[number]>;
      expect(usage.calls).toBeGreaterThan(0);
      expect(usage.costUsd).toBe(0);
      expect(usage.mock).toBe(true);
      expect(usage.errors).toBe(0);
    }
    expect(result.record.costNote).toContain('All costs are mock');
    expect(result.record.debate.debateBudgetPerDay).toBe(2500);
    expect(result.record.debate.nightChatBudgetPerNight).toBe(1000);
  });

  it('a Wolf kill is delivered, and the Seer dies revealed when targeted', async () => {
    // Wolf 0 is scripted to target the Seer (seat 2). Wolf 1 defaults to
    // the lowest living non-Wolf, which is also seat 2. Both agree.
    const game = new WerewolfGame({ gameId: 'w-driver-3', roles: ROLES });
    const killSeer: MockHandler = (req) => {
      const offered = new Set(req.tools.map((t) => t.name));
      if (offered.has('choose_kill')) {
        return {
          text: 'Kill the Seer.',
          toolCalls: [{ id: 'kill-seer', name: 'choose_kill', arguments: { target_id: 2 } }],
          usage: { inputTokens: 100, outputTokens: 20 },
          stopReason: 'tool_calls',
        };
      }
      return defaultMockHandler(req);
    };
    const result = await runGame(game, makeSeats({ 0: killSeer }));
    expect(result.record.nightKills[0]).toMatchObject({ targetId: 2 });
    expect(game.getPlayer(2).roleRevealed).toBe(true);
    expect(result.fallbacks).toEqual([]);
  });
});

describe('tie votes and fallbacks', () => {
  it('a tied vote means no elimination and the game still completes', async () => {
    const game = new WerewolfGame({ gameId: 'w-driver-4', roles: ROLES });
    // Day 1, after the Seer (seat 2) dies at night, 6 seats live: tie 3-3.
    // Seats 0, 3, 4 vote for 1; seats 1, 5, 6 vote for 0.
    const seats = makeSeats({
      0: voteFor(1),
      3: voteFor(1),
      4: voteFor(1),
      1: voteFor(0),
      5: voteFor(0),
      6: voteFor(0),
    });
    const result = await runGame(game, seats);
    expect(game.isOver()).toBe(true);
    const tieEvent = result.record.events.find((e) => e.kind === 'day-no-elimination');
    expect(tieEvent).toMatchObject({ kind: 'day-no-elimination', round: 1, reason: 'tie' });
  });

  it('a silent Wolf falls back to the lowest living non-Wolf victim', async () => {
    const game = new WerewolfGame({ gameId: 'w-driver-5', roles: ROLES });
    const result = await runGame(game, makeSeats({ 0: silentHandler }), {}, { maxRetries: 1 });
    expect(result.fallbacks.some((f) => f.seatId === 0 && f.step === 'choose_kill')).toBe(true);
    expect(game.isOver()).toBe(true);
  });

  it('a silent voter falls back to abstain', async () => {
    const game = new WerewolfGame({ gameId: 'w-driver-6', roles: ROLES });
    const result = await runGame(game, makeSeats({ 4: silentHandler }), {}, { maxRetries: 1 });
    expect(result.fallbacks.some((f) => f.seatId === 4 && f.step === 'vote_player')).toBe(true);
    expect(result.record.dayVotes.some((v) => v.voterId === 4 && v.targetId === null)).toBe(true);
    expect(game.isOver()).toBe(true);
  });

  it('a silent Seer means the night resolves without a check', async () => {
    const game = new WerewolfGame({ gameId: 'w-driver-7', roles: ROLES });
    const result = await runGame(game, makeSeats({ 2: silentHandler }), {}, { maxRetries: 1 });
    expect(result.record.seerChecks).toHaveLength(0);
    // A silent Seer is not a fallback: the check is optional, so a Seer
    // that says nothing simply means tonight has no check.
    expect(result.fallbacks.some((f) => f.seatId === 2 && f.step === 'check_player')).toBe(false);
    expect(game.isOver()).toBe(true);
  });
});

describe('driver guards', () => {
  it('rejects the wrong seat count', async () => {
    const game = new WerewolfGame({ gameId: 'w-driver-8', roles: ROLES });
    const seats = makeSeats().slice(0, 6);
    await expect(runGame(game, seats)).rejects.toThrow(/7 seats/);
  });

  it('the round fuse throws MaxRoundsExceeded', async () => {
    const game = new WerewolfGame({ gameId: 'w-driver-9', roles: ROLES });
    await expect(runGame(game, makeSeats(), {}, { maxRounds: 0 })).rejects.toThrow(MaxRoundsExceeded);
  });
});
