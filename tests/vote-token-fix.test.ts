// Vote token fix tests. Mock provider only: no network, no live LLM
// calls, deterministic only.
//
// The fix: single-tool decision acts (vote, night kill, night check)
// send maxTokens 1024 to the provider, down from the 4096 default.
// Games 001 and 002 proved DeepSeek vote attempts can burn a full
// 4096-token call on reasoning and return no tool call (finishReason
// 'length', outputTokens exactly 4096). The cap bounds that waste.
// The vote prompt is also terse now: STATE block plus only the last 3
// public messages, instead of the full debate transcript.
import { describe, expect, it } from 'vitest';
import { WerewolfGame, type Role } from '../src/engine/index.js';
import { DECISION_MAX_TOKENS, WerewolfAgent } from '../src/agents/agent.js';
import { MockProvider, defaultMockHandler, type MockHandler } from '../src/agents/mock.js';
import { buildVotePrompt } from '../src/agents/prompts.js';
import { runGame, type DriverSeat } from '../src/agents/driver.js';
import type { ChatMessage, CompleteRequest } from '../src/agents/types.js';

// Fixed roles: 0 Wolf, 1 Wolf, 2 Seer, 3-6 Villagers.
const ROLES: Role[] = ['wolf', 'wolf', 'seer', 'villager', 'villager', 'villager', 'villager'];

function newGame(): WerewolfGame {
  return new WerewolfGame({ gameId: 'w-vote-fix', roles: ROLES });
}

/** A handler that records every request's maxTokens, then answers like the default mock. */
function capturingHandler(seen: Array<{ tools: string[]; maxTokens: number | undefined }>): MockHandler {
  return (req: CompleteRequest) => {
    seen.push({ tools: req.tools.map((t) => t.name), maxTokens: req.maxTokens });
    return defaultMockHandler(req);
  };
}

function agentFor(seatId: number, seen: Array<{ tools: string[]; maxTokens: number | undefined }>, maxTokens?: number): WerewolfAgent {
  return new WerewolfAgent({
    seatId,
    provider: new MockProvider(capturingHandler(seen)),
    model: `mock-${seatId}`,
    getApiKey: () => 'mock-key',
    ...(maxTokens !== undefined ? { maxTokens } : {}),
  });
}

function voteMessages(): ChatMessage[] {
  return [0, 1, 2, 3, 4, 5].map((i) => ({
    seq: i,
    round: 1,
    channel: 'public' as const,
    senderId: i % 7,
    text: `debate message number ${i} with distinctive text ${'x'.repeat(20)}`,
    tokens: 0,
  }));
}

describe('decision cap', () => {
  it('DECISION_MAX_TOKENS is 1024', () => {
    expect(DECISION_MAX_TOKENS).toBe(1024);
  });

  it('voteAct passes 1024 to the provider, with no agent-wide cap set', async () => {
    const seen: Array<{ tools: string[]; maxTokens: number | undefined }> = [];
    const game = newGame();
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight();
    const agent = agentFor(4, seen);
    const { toolCalls } = await agent.voteAct(game.seatView(4), []);
    expect(toolCalls).toHaveLength(1);
    expect(toolCalls[0]?.name).toBe('vote_player');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.maxTokens).toBe(1024);
  });

  it('voteAct still passes 1024 when the agent was built with maxTokens 4096 (live runner shape)', async () => {
    const seen: Array<{ tools: string[]; maxTokens: number | undefined }> = [];
    const game = newGame();
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight();
    const agent = agentFor(4, seen, 4096);
    await agent.voteAct(game.seatView(4), []);
    expect(seen[0]?.maxTokens).toBe(1024);
  });

  it('night kill and night check pass 1024 too', async () => {
    const seen: Array<{ tools: string[]; maxTokens: number | undefined }> = [];
    const game = newGame();
    const wolf = agentFor(0, seen);
    await wolf.nightKillAct(game.seatView(0), []);
    expect(seen[0]?.maxTokens).toBe(1024);
    expect(seen[0]?.tools).toEqual(['choose_kill']);
    const seer = agentFor(2, seen);
    await seer.nightCheckAct(game.seatView(2));
    expect(seen[1]?.maxTokens).toBe(1024);
    expect(seen[1]?.tools).toEqual(['check_player']);
  });

  it('debateAct does not use the decision cap: it passes the agent-wide cap, or nothing', async () => {
    const seenCapped: Array<{ tools: string[]; maxTokens: number | undefined }> = [];
    const game = newGame();
    const capped = agentFor(3, seenCapped, 4096);
    await capped.debateAct(game.seatView(3), [], 2500);
    expect(seenCapped[0]?.maxTokens).toBe(4096);

    const seenUncapped: Array<{ tools: string[]; maxTokens: number | undefined }> = [];
    const uncapped = agentFor(3, seenUncapped);
    await uncapped.debateAct(game.seatView(3), [], 2500);
    expect(seenUncapped[0]?.maxTokens).toBeUndefined();
  });
});

describe('terse vote prompt', () => {
  it('keeps the STATE block the mock parses, but drops all but the last 3 public messages', () => {
    const game = newGame();
    const prompt = buildVotePrompt(game.seatView(4), voteMessages());
    expect(prompt).toContain('STATE');
    expect(prompt).toContain('Seat: 4');
    expect(prompt).toContain('Living:');
    expect(prompt).not.toContain('PUBLIC DEBATE SO FAR');
    expect(prompt).toContain('LAST 3 PUBLIC MESSAGES');
    // Last three messages present, first three gone.
    expect(prompt).toContain('debate message number 5');
    expect(prompt).toContain('debate message number 4');
    expect(prompt).toContain('debate message number 3');
    expect(prompt).not.toContain('debate message number 0');
    expect(prompt).not.toContain('debate message number 1');
    expect(prompt).not.toContain('debate message number 2');
    // Tells the model to call the tool now, with no explanation.
    expect(prompt).toContain('Do not explain');
    expect(prompt).toContain('Call the tool now');
  });

  it('truncates a long recent message to 200 chars', () => {
    const game = newGame();
    const longText = `long message ${'y'.repeat(300)}`;
    const messages: ChatMessage[] = [{ seq: 0, round: 1, channel: 'public', senderId: 3, text: longText, tokens: 0 }];
    const prompt = buildVotePrompt(game.seatView(4), messages);
    expect(prompt).not.toContain(longText);
    expect(prompt).toContain('long message');
    expect(prompt).toContain('...');
  });

  it('a vote prompt with no messages says so, instead of an empty section', () => {
    const game = newGame();
    const prompt = buildVotePrompt(game.seatView(4), []);
    expect(prompt).toContain('No messages yet.');
  });
});

describe('mock game still works with the fix', () => {
  it('a full mock game completes with no fallbacks', async () => {
    const game = new WerewolfGame({ gameId: 'w-vote-fix-game', roles: ROLES });
    const seats: DriverSeat[] = ROLES.map((_, seatId) => ({
      seatId,
      model: `mock-${seatId}`,
      agent: new WerewolfAgent({
        seatId,
        provider: new MockProvider(defaultMockHandler),
        model: `mock-${seatId}`,
        getApiKey: () => 'mock-key',
      }),
    }));
    const result = await runGame(game, seats);
    expect(result.game.isOver()).toBe(true);
    expect(result.game.getWinner()).not.toBeNull();
    expect(result.fallbacks).toEqual([]);
    expect(result.record.attemptDiagnostics).toEqual([]);
  });

  it('a retry still works after a text-only vote attempt', async () => {
    const game = newGame();
    let calls = 0;
    const flaky: MockHandler = (req) => {
      calls += 1;
      if (calls === 1) {
        return { text: 'thinking, no tool yet', toolCalls: [], usage: { inputTokens: 100, outputTokens: 20 }, stopReason: 'stop' };
      }
      return defaultMockHandler(req);
    };
    const agent = new WerewolfAgent({
      seatId: 4,
      provider: new MockProvider(flaky),
      model: 'mock-4',
      getApiKey: () => 'mock-key',
    });
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight();
    // First attempt is text-only; the driver retries, and the second
    // attempt votes. Directly here, the first voteAct call returns no
    // tool call and the second returns one, both at the 1024 cap.
    const first = await agent.voteAct(game.seatView(4), []);
    expect(first.toolCalls).toHaveLength(0);
    const second = await agent.voteAct(game.seatView(4), []);
    expect(second.toolCalls).toHaveLength(1);
    expect(second.toolCalls[0]?.name).toBe('vote_player');
    expect(calls).toBe(2);
  });
});
