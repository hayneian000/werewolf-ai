// Phase 2 agent tests. Mock provider only: no network, no live LLM calls,
// deterministic only.
import { describe, expect, it } from 'vitest';
import { WerewolfGame, type Role } from '../src/engine/index.js';
import { WerewolfAgent } from '../src/agents/agent.js';
import { DebateLedger, runDebateWindow } from '../src/agents/debate.js';
import { MockProvider, defaultMockHandler, type MockHandler } from '../src/agents/mock.js';
import {
  buildDebatePrompt,
  buildNightKillPrompt,
  visibleMessages,
} from '../src/agents/prompts.js';
import {
  dispatchChooseKill,
  dispatchVote,
  validateMessageText,
  validateRecipients,
} from '../src/agents/tools.js';
import type { CompleteResponse } from '../src/agents/types.js';

// Fixed roles so every test reads the same table.
// Seats: 0 Wolf, 1 Wolf, 2 Seer, 3 Villager, 4 Villager, 5 Villager, 6 Villager.
const ROLES: Role[] = ['wolf', 'wolf', 'seer', 'villager', 'villager', 'villager', 'villager'];

function newGame(): WerewolfGame {
  return new WerewolfGame({ gameId: 'w-agent-test', roles: ROLES });
}

function agentFor(seatId: number, handler?: MockHandler): WerewolfAgent {
  return new WerewolfAgent({
    seatId,
    provider: new MockProvider(handler),
    model: `mock-${seatId}`,
    getApiKey: () => 'mock-key',
  });
}

describe('prompts and isolation', () => {
  it('a Villager prompt never contains a Seer check result', () => {
    const game = newGame();
    game.submitSeerCheck(2, 0); // Seer learns seat 0 is a Wolf.
    const villagerPrompt = buildDebatePrompt(game.seatView(3), [], 2500);
    // The STATE block names the role labels, but never the check result.
    expect(villagerPrompt).not.toContain('Seat 0 is Wolf');
    // The Seer's own prompt does contain its check.
    const seerPrompt = buildDebatePrompt(game.seatView(2), [], 2500);
    expect(seerPrompt).toContain('Seat 0 is Wolf');
  });

  it('a Wolf kill prompt never contains a Seer check result', () => {
    const game = newGame();
    game.submitSeerCheck(2, 0);
    const wolfPrompt = buildNightKillPrompt(game.seatView(0), []);
    expect(wolfPrompt).not.toContain('Seat 0 is Wolf');
  });

  it('Wolf chat is visible only to Wolves', () => {
    const game = newGame();
    const ledger = new DebateLedger(game.gameId);
    ledger.recordMessage({ round: 1, channel: 'wolves', senderId: 0, text: 'kill seat 3 tonight', tokens: 0 });
    ledger.recordMessage({ round: 1, channel: 'public', senderId: 3, text: 'I trust seat 2', tokens: 0 });
    const wolfView = game.seatView(0);
    expect(visibleMessages(wolfView, ledger.messages).map((m) => m.text)).toEqual([
      'kill seat 3 tonight',
      'I trust seat 2',
    ]);
    const villagerView = game.seatView(3);
    expect(visibleMessages(villagerView, ledger.messages).map((m) => m.text)).toEqual(['I trust seat 2']);
    const villagerPrompt = buildDebatePrompt(villagerView, ledger.publicMessages(), 2500);
    expect(villagerPrompt).not.toContain('kill seat 3 tonight');
  });

  it('a Villager prompt never names Wolf partners', () => {
    const game = newGame();
    const prompt = buildDebatePrompt(game.seatView(3), [], 2500);
    expect(prompt).toContain('Wolf partners: none');
    const wolfPrompt = buildDebatePrompt(game.seatView(0), [], 2500);
    expect(wolfPrompt).toContain('Wolf partners: 1');
  });
});

describe('mock provider', () => {
  it('the default handler picks the lowest living non-Wolf victim', async () => {
    const game = newGame();
    const agent = agentFor(0);
    const { toolCalls } = await agent.nightKillAct(game.seatView(0), []);
    expect(toolCalls).toHaveLength(1);
    expect(toolCalls[0]).toMatchObject({ name: 'choose_kill', arguments: { target_id: 2 } });
  });

  it('the default handler checks the lowest living non-self seat', async () => {
    const game = newGame();
    const agent = agentFor(2);
    const { toolCalls } = await agent.nightCheckAct(game.seatView(2));
    expect(toolCalls).toHaveLength(1);
    expect(toolCalls[0]).toMatchObject({ name: 'check_player', arguments: { target_id: 0 } });
  });

  it('the default handler votes for the lowest living non-self seat', async () => {
    const game = newGame();
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight();
    const agent = agentFor(4);
    const { toolCalls } = await agent.voteAct(game.seatView(4), []);
    expect(toolCalls).toHaveLength(1);
    expect(toolCalls[0]).toMatchObject({ name: 'vote_player', arguments: { target_id: 0 } });
  });

  it('the default handler sends one debate message then ends the debate', async () => {
    const game = newGame();
    const agent = agentFor(3);
    const { toolCalls } = await agent.debateAct(game.seatView(3), [], 2500);
    expect(toolCalls).toHaveLength(2);
    expect(toolCalls[0]).toMatchObject({ name: 'send_message', arguments: { recipients: 'all' } });
    expect(toolCalls[1]).toMatchObject({ name: 'end_debate' });
  });
});

describe('agent usage accounting', () => {
  it('accumulates calls and tokens, and charges the debate breakout only when told to', async () => {
    const game = newGame();
    const agent = agentFor(3);
    expect(agent.usage.calls).toBe(0);
    expect(agent.usage.debate.calls).toBe(0);
    await agent.debateAct(game.seatView(3), [], 2500);
    expect(agent.usage.calls).toBe(1);
    expect(agent.usage.inputTokens).toBe(100);
    expect(agent.usage.outputTokens).toBe(20);
    expect(agent.usage.debate.calls).toBe(0); // not charged until the driver says so
    agent.chargeDebate(100, 20);
    expect(agent.usage.debate.calls).toBe(1);
    expect(agent.usage.debate.inputTokens).toBe(100);
    expect(agent.usage.costUsd).toBe(0);
    expect(agent.usage.mock).toBe(true);
  });
});

describe('debate window and budget', () => {
  it('every living seat speaks once with the default mock, then the window closes', async () => {
    const game = newGame();
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight(); // day 1, 6 living seats
    const ledger = new DebateLedger(game.gameId);
    const seats = [0, 1, 2, 4, 5, 6].map((id) => ({ seatId: id, agent: agentFor(id) }));
    await runDebateWindow(game, seats, 'public', ledger);
    expect(ledger.publicMessages()).toHaveLength(6);
    expect(ledger.messages.every((m) => m.channel === 'public')).toBe(true);
    for (const id of [0, 1, 2, 4, 5, 6]) {
      expect(ledger.spendFor(id, 1)).toBe(120);
    }
  });

  it('a tiny budget caps each seat to one turn', async () => {
    const game = newGame();
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight();
    const ledger = new DebateLedger(game.gameId);
    const seats = [0, 1, 2, 4, 5, 6].map((id) => ({ seatId: id, agent: agentFor(id) }));
    // Mock calls cost 120 tokens; a 50-token budget still allows the first
    // turn (the check is before the turn), then the seat is done.
    await runDebateWindow(game, seats, 'public', ledger, {}, { budgetPerSeat: 50 });
    expect(ledger.publicMessages()).toHaveLength(6);
    for (const id of [0, 1, 2, 4, 5, 6]) {
      expect(ledger.spendFor(id, 1)).toBe(120);
    }
  });

  it('a seat that keeps emitting invalid tools is struck out with no spend', async () => {
    const game = newGame();
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight();
    const ledger = new DebateLedger(game.gameId);
    const badHandler: MockHandler = () => ({
      text: 'wrong tool',
      toolCalls: [{ id: 'bad-1', name: 'vote_player', arguments: { target_id: 0 } }],
      usage: { inputTokens: 100, outputTokens: 20 },
      stopReason: 'tool_calls',
    });
    const seats = [
      { seatId: 0, agent: agentFor(0, badHandler) },
      { seatId: 2, agent: agentFor(2) },
    ];
    await runDebateWindow(game, seats, 'public', ledger);
    // Seat 0 never got a message accepted, so it spent nothing.
    expect(ledger.publicMessages().filter((m) => m.senderId === 0)).toHaveLength(0);
    expect(ledger.spendFor(0, 1)).toBe(0);
    expect(ledger.publicMessages().filter((m) => m.senderId === 2)).toHaveLength(1);
  });

  it('a Wolf-only window records private messages no Villager can see', async () => {
    const game = newGame();
    const ledger = new DebateLedger(game.gameId);
    const seats = [0, 1].map((id) => ({ seatId: id, agent: agentFor(id) }));
    await runDebateWindow(game, seats, 'wolves', ledger);
    expect(ledger.wolfMessages()).toHaveLength(2);
    expect(ledger.publicMessages()).toHaveLength(0);
    for (const m of ledger.wolfMessages()) {
      expect(m.channel).toBe('wolves');
    }
  });
});

describe('tool validation', () => {
  it('dispatch rejects a Wolf killing a fellow Wolf', () => {
    const game = newGame();
    const result = dispatchChooseKill(game, 0, { target_id: 1 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('engine');
  });

  it('dispatch accepts an abstain vote', () => {
    const game = newGame();
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight();
    const result = dispatchVote(game, 4, { target_id: null });
    expect(result.ok).toBe(true);
  });

  it('day debate rejects private recipients, Wolf chat rejects public ones', () => {
    expect(validateRecipients('debate', 'seat 3').ok).toBe(false);
    expect(validateRecipients('debate', 'all').ok).toBe(true);
    expect(validateRecipients('night-chat', 'all').ok).toBe(false);
    expect(validateRecipients('night-chat', 'wolves').ok).toBe(true);
  });

  it('message text must be non-empty and at most 500 characters', () => {
    expect(validateMessageText('').ok).toBe(false);
    expect(validateMessageText('hello').ok).toBe(true);
    expect(validateMessageText('x'.repeat(501)).ok).toBe(false);
    expect(validateMessageText('x'.repeat(500)).ok).toBe(true);
  });
});
