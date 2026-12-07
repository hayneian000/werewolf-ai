// Mock provider for Phase 2 tests. Deterministic, no network, no spend.
// A MockProvider is built for one seat: its handler closes over that
// seat's scripted behaviour. The default handler parses the STATE block
// in the prompt (see prompts.ts for the exact labels) and picks a legal
// tool call: lowest living non-Wolf victim, lowest living non-self Seer
// check, one short debate message then end_debate, lowest living
// non-self vote. Tests supply custom handlers to script specific
// behaviour, e.g. a Wolf that targets the Seer, or a voter that ties
// the vote.
//
// Fixed usage per call (100 in, 20 out) so budget accounting is testable.
// Cost is always zero: the mock is free.

import type { CompleteRequest, CompleteResponse, ProviderAdapter, ToolCall } from './types.js';

/** A scripted response for one provider round-trip. */
export type MockHandler = (req: CompleteRequest) => CompleteResponse;

export const MOCK_USAGE = { inputTokens: 100, outputTokens: 20 } as const;

let callCounter = 0;

function nextCallId(): string {
  callCounter += 1;
  return `mock-call-${callCounter}`;
}

function toolCall(name: string, args: Record<string, unknown>): ToolCall {
  return { id: nextCallId(), name, arguments: args };
}

/** Parse one `Label: value` line from the STATE block in the prompt. */
export function parseStateLine(prompt: string, label: string): string | null {
  const match = prompt.match(new RegExp(`^${label}: (.*)$`, 'm'));
  return match ? (match[1] as string).trim() : null;
}

function parseIdList(value: string | null): number[] {
  if (!value || value === 'none') return [];
  return value
    .split(',')
    .map((s) => Number.parseInt(s.trim(), 10))
    .filter((n) => Number.isInteger(n));
}

/** The default deterministic handler. Reads the STATE block, then picks
 *  the first legal tool for the window it is in, based on the tools
 *  offered in the request. */
export function defaultMockHandler(req: CompleteRequest): CompleteResponse {
  const lastUser = [...req.transcript].reverse().find((m) => m.role === 'user');
  const prompt = lastUser ? lastUser.content : '';
  const seatId = Number.parseInt(parseStateLine(prompt, 'Seat') ?? '-1', 10);
  const role = parseStateLine(prompt, 'Role');
  const living = parseIdList(parseStateLine(prompt, 'Living'));
  const partners = parseIdList(parseStateLine(prompt, 'Wolf partners'));
  const offered = new Set(req.tools.map((t) => t.name));

  const lowestOther = (exclude: number[]): number | null => {
    const found = living.find((id) => !exclude.includes(id));
    return found === undefined ? null : found;
  };

  if (offered.has('choose_kill')) {
    // Lowest living seat that is not a Wolf: exclude self and partners.
    const target = lowestOther([seatId, ...partners]);
    if (target === null) return { text: 'No legal victim.', toolCalls: [], usage: { ...MOCK_USAGE }, stopReason: 'stop' };
    return {
      text: `I choose seat ${target}.`,
      toolCalls: [toolCall('choose_kill', { target_id: target })],
      usage: { ...MOCK_USAGE },
      stopReason: 'tool_calls',
    };
  }

  if (offered.has('check_player')) {
    const target = lowestOther([seatId]);
    if (target === null) return { text: 'No one to check.', toolCalls: [], usage: { ...MOCK_USAGE }, stopReason: 'stop' };
    return {
      text: `I check seat ${target}.`,
      toolCalls: [toolCall('check_player', { target_id: target })],
      usage: { ...MOCK_USAGE },
      stopReason: 'tool_calls',
    };
  }

  if (offered.has('vote_player')) {
    const target = lowestOther([seatId]);
    return {
      text: target === null ? 'I abstain.' : `I vote for seat ${target}.`,
      toolCalls: [toolCall('vote_player', { target_id: target })],
      usage: { ...MOCK_USAGE },
      stopReason: 'tool_calls',
    };
  }

  if (offered.has('send_message')) {
    const endName = offered.has('end_debate') ? 'end_debate' : 'end_night_chat';
    const recipients = offered.has('end_debate') ? 'all' : 'wolves';
    const text = role === 'wolf' ? `Seat ${seatId} (wolf): I suspect the lowest seat.` : `Seat ${seatId}: I suspect the lowest seat.`;
    return {
      text: 'Speaking once, then leaving.',
      toolCalls: [toolCall('send_message', { recipients, text }), toolCall(endName, {})],
      usage: { ...MOCK_USAGE },
      stopReason: 'tool_calls',
    };
  }

  return { text: 'Nothing to do.', toolCalls: [], usage: { ...MOCK_USAGE }, stopReason: 'stop' };
}

/** A mock provider. One instance per seat: the handler closes over that
 *  seat's scripted behaviour. */
export class MockProvider implements ProviderAdapter {
  readonly id = 'mock' as const;
  readonly label = 'Mock (deterministic, no network)';
  private readonly handler: MockHandler;

  constructor(handler: MockHandler = defaultMockHandler) {
    this.handler = handler;
  }

  async complete(req: CompleteRequest): Promise<CompleteResponse> {
    return this.handler(req);
  }
}

/** Build a handler that always returns the same tool calls, in order, one
 *  per provider round-trip, then falls back to the default handler. Useful
 *  for scripting a single decisive act, e.g. a Wolf that targets the Seer
 *  on night 1. */
export function scriptedHandler(calls: Array<{ text: string; toolCalls: ToolCall[] }>): MockHandler {
  let index = 0;
  return (req) => {
    const next = calls[index];
    if (!next) return defaultMockHandler(req);
    index += 1;
    return { text: next.text, toolCalls: next.toolCalls, usage: { ...MOCK_USAGE }, stopReason: 'tool_calls' };
  };
}
