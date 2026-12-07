// Vote fallback instrumentation tests. Mock provider only: no network,
// no live LLM calls, deterministic only.
//
// The gap this covers: game w-20261206-001 seat 5 failed to vote in 4
// attempts with 0 recorded errors, so the cause was not in the record.
// Every failed attempt must now carry a diagnostic: attempt number,
// raw text truncated to 500 chars, tool calls present (or none), finish
// reason, and token usage.
import { describe, expect, it } from 'vitest';
import { WerewolfGame, type Role } from '../src/engine/index.js';
import { WerewolfAgent } from '../src/agents/agent.js';
import { DebateLedger, runDebateWindow } from '../src/agents/debate.js';
import { runGame, type DriverSeat } from '../src/agents/driver.js';
import { MockProvider, defaultMockHandler, type MockHandler } from '../src/agents/mock.js';
import type { CompleteResponse } from '../src/agents/types.js';

// Fixed roles: 0 Wolf, 1 Wolf, 2 Seer, 3-6 Villagers.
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

function resp(text: string, toolCalls: CompleteResponse['toolCalls'], stopReason = 'stop'): CompleteResponse {
  return { text, toolCalls, usage: { inputTokens: 100, outputTokens: 20 }, stopReason };
}

/** Handler that returns no tool calls at all, with text. */
const textOnlyHandler: MockHandler = () => resp('I think seat 0 is a wolf, but I will not call the tool.', []);

/** Handler that returns a long text-only reply, over the 500-char cap. */
const longTextHandler: MockHandler = () => resp('x'.repeat(800), []);

/** Handler that returns the wrong tool in a vote window. */
const wrongToolHandler: MockHandler = () =>
  resp('sending a message instead', [
    { id: 'wrong-1', name: 'send_message', arguments: { recipients: 'all', text: 'hello' } },
  ], 'tool_calls');

/** Handler that votes for a dead / non-existent seat. */
const invalidTargetHandler: MockHandler = (req) => {
  const offered = new Set(req.tools.map((t) => t.name));
  if (offered.has('vote_player')) {
    return resp('I vote for seat 99.', [
      { id: 'bad-1', name: 'vote_player', arguments: { target_id: 99 } },
    ], 'tool_calls');
  }
  return defaultMockHandler(req);
};

/** Handler that calls vote_player with malformed args (no target_id). */
const malformedHandler: MockHandler = (req) => {
  const offered = new Set(req.tools.map((t) => t.name));
  if (offered.has('vote_player')) {
    return resp('I vote.', [{ id: 'bad-2', name: 'vote_player', arguments: {} }], 'tool_calls');
  }
  return defaultMockHandler(req);
};

/** Handler that returns a tool call with an empty name. */
const emptyNameHandler: MockHandler = (req) => {
  const offered = new Set(req.tools.map((t) => t.name));
  if (offered.has('vote_player')) {
    return resp('I vote.', [{ id: 'bad-3', name: '', arguments: { target_id: 0 } }], 'tool_calls');
  }
  return defaultMockHandler(req);
};

describe('vote fallback diagnostics', () => {
  it('a text-only voter gets no_tool_call diagnostics on every attempt', async () => {
    const game = new WerewolfGame({ gameId: 'w-diag-1', roles: ROLES });
    const result = await runGame(game, makeSeats({ 4: textOnlyHandler }), {}, { maxRetries: 1 });
    const fb = result.fallbacks.find((f) => f.seatId === 4 && f.step === 'vote_player');
    expect(fb).toBeDefined();
    expect(fb?.diagnostics).toHaveLength(2); // maxRetries 1 = 2 attempts
    for (const d of fb?.diagnostics ?? []) {
      expect(d.outcome).toBe('no_tool_call');
      expect(d.toolCalls).toEqual([]);
      expect(d.finishReason).toBe('stop');
      expect(d.textPreview).toContain('I think seat 0 is a wolf');
      expect(d.inputTokens).toBe(100);
      expect(d.outputTokens).toBe(20);
      expect(d.attempt).toBeGreaterThanOrEqual(0);
      expect(d.model).toBe('mock-4');
    }
    expect(result.record.attemptDiagnostics).toEqual(expect.arrayContaining(fb?.diagnostics ?? []));
  });

  it('long text is truncated to 500 chars in the diagnostic', async () => {
    const game = new WerewolfGame({ gameId: 'w-diag-2', roles: ROLES });
    const result = await runGame(game, makeSeats({ 4: longTextHandler }), {}, { maxRetries: 0 });
    const fb = result.fallbacks.find((f) => f.seatId === 4 && f.step === 'vote_player');
    const preview = fb?.diagnostics?.[0]?.textPreview ?? '';
    expect(preview.length).toBeLessThan(800);
    expect(preview).toContain('[truncated]');
    expect(preview).toHaveLength(500 + '... [truncated]'.length);
  });

  it('a wrong-tool voter gets wrong_tool diagnostics', async () => {
    const game = new WerewolfGame({ gameId: 'w-diag-3', roles: ROLES });
    const result = await runGame(game, makeSeats({ 4: wrongToolHandler }), {}, { maxRetries: 0 });
    const fb = result.fallbacks.find((f) => f.seatId === 4 && f.step === 'vote_player');
    expect(fb?.diagnostics?.[0]?.outcome).toBe('wrong_tool');
    expect(fb?.diagnostics?.[0]?.toolCalls).toEqual([
      { name: 'send_message', arguments: { recipients: 'all', text: 'hello' } },
    ]);
    expect(fb?.diagnostics?.[0]?.error).toContain('vote_player');
  });

  it('an invalid vote target gets a rejected diagnostic with the engine code', async () => {
    const game = new WerewolfGame({ gameId: 'w-diag-4', roles: ROLES });
    const result = await runGame(game, makeSeats({ 4: invalidTargetHandler }), {}, { maxRetries: 0 });
    const fb = result.fallbacks.find((f) => f.seatId === 4 && f.step === 'vote_player');
    expect(fb?.diagnostics?.[0]?.outcome).toBe('rejected');
    expect(fb?.diagnostics?.[0]?.error).toContain('engine');
    expect(fb?.diagnostics?.[0]?.toolCalls[0]).toMatchObject({ name: 'vote_player', arguments: { target_id: 99 } });
  });

  it('malformed vote args get a malformed_args diagnostic', async () => {
    const game = new WerewolfGame({ gameId: 'w-diag-5', roles: ROLES });
    const result = await runGame(game, makeSeats({ 4: malformedHandler }), {}, { maxRetries: 0 });
    const fb = result.fallbacks.find((f) => f.seatId === 4 && f.step === 'vote_player');
    expect(fb?.diagnostics?.[0]?.outcome).toBe('malformed_args');
    expect(fb?.diagnostics?.[0]?.error).toContain('bad_args');
  });

  it('an empty tool name is a wrong_tool diagnostic, not a crash', async () => {
    const game = new WerewolfGame({ gameId: 'w-diag-6', roles: ROLES });
    const result = await runGame(game, makeSeats({ 4: emptyNameHandler }), {}, { maxRetries: 0 });
    const fb = result.fallbacks.find((f) => f.seatId === 4 && f.step === 'vote_player');
    expect(fb?.diagnostics?.[0]?.outcome).toBe('wrong_tool');
    expect(fb?.diagnostics?.[0]?.toolCalls[0]?.name).toBe('');
  });

  it('a valid vote still works and produces no diagnostics', async () => {
    const game = new WerewolfGame({ gameId: 'w-diag-7', roles: ROLES });
    const result = await runGame(game, makeSeats());
    expect(result.fallbacks).toEqual([]);
    expect(result.record.attemptDiagnostics).toEqual([]);
  });
});

describe('kill and check diagnostics', () => {
  it('a silent Wolf kill fallback carries no_tool_call diagnostics', async () => {
    const silent: MockHandler = () => resp('', []);
    const game = new WerewolfGame({ gameId: 'w-diag-8', roles: ROLES });
    const result = await runGame(game, makeSeats({ 0: silent }), {}, { maxRetries: 0 });
    const fb = result.fallbacks.find((f) => f.seatId === 0 && f.step === 'choose_kill');
    expect(fb?.diagnostics?.[0]?.outcome).toBe('no_tool_call');
    expect(fb?.diagnostics?.[0]?.step).toBe('choose_kill');
  });

  it('a silent Seer check is diagnosed in the record even though it is not a fallback', async () => {
    const silent: MockHandler = () => resp('', []);
    const game = new WerewolfGame({ gameId: 'w-diag-9', roles: ROLES });
    const result = await runGame(game, makeSeats({ 2: silent }), {}, { maxRetries: 0 });
    expect(result.record.seerChecks).toHaveLength(0);
    expect(result.fallbacks.some((f) => f.step === 'check_player')).toBe(false);
    const d = result.record.attemptDiagnostics.find((x) => x.step === 'check_player' && x.seatId === 2);
    expect(d?.outcome).toBe('no_tool_call');
  });
});

describe('debate diagnostics', () => {
  it('a silent debate turn is diagnosed in the ledger and the record', async () => {
    const game = new WerewolfGame({ gameId: 'w-diag-10', roles: ROLES });
    game.submitWolfKill(0, 3);
    game.submitWolfKill(1, 3);
    game.resolveNight();
    const ledger = new DebateLedger(game.gameId);
    const silent: MockHandler = () => resp('thinking out loud, no tool', []);
    // Seat 3 was killed at night, so debate with living seat 4.
    const seats = [4].map((id) => ({
      seatId: id,
      agent: new WerewolfAgent({
        seatId: id,
        provider: new MockProvider(silent),
        model: `mock-${id}`,
        getApiKey: () => 'mock-key',
      }),
    }));
    await runDebateWindow(game, seats, 'public', ledger);
    expect(ledger.diagnostics.length).toBeGreaterThan(0);
    expect(ledger.diagnostics[0]?.outcome).toBe('no_tool_call');
    expect(ledger.diagnostics[0]?.step).toBe('debate');
    expect(ledger.diagnostics[0]?.textPreview).toContain('thinking out loud');
  });
});
