// OpenRouter adapter tests. Offline: global fetch is stubbed, no network,
// no key, no spend. Verifies the wire shape, tool-call parsing, usage and
// cost accounting, and error handling.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { OpenRouterProvider, OPENROUTER_MODELS } from '../src/agents/openrouter.js';
import type { CompleteRequest } from '../src/agents/types.js';

function baseRequest(overrides: Partial<CompleteRequest> = {}): CompleteRequest {
  return {
    apiKey: 'test-key-never-logged',
    model: 'deepseek/deepseek-v4.1-flash',
    system: 'You are Seat 0.',
    transcript: [{ role: 'user', content: 'Vote now.' }],
    tools: [
      {
        name: 'vote_player',
        description: 'Vote one player out.',
        parameters: { type: 'object', properties: { target_id: { type: ['integer', 'null'] } }, required: ['target_id'] },
      },
    ],
    ...overrides,
  };
}

function stubFetch(body: unknown, ok = true, status = 200, statusText = 'OK'): { calls: Array<{ url: string; init: RequestInit }> } {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return {
        ok,
        status,
        statusText,
        text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
        json: async () => body,
      } as Response;
    }),
  );
  return { calls };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OpenRouterProvider', () => {
  it('posts to the OpenRouter chat completions endpoint with tool_choice auto', async () => {
    const { calls } = stubFetch({
      choices: [
        {
          message: {
            content: 'I vote for seat 1.',
            tool_calls: [{ id: 'call-1', function: { name: 'vote_player', arguments: '{"target_id":1}' } }],
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: { prompt_tokens: 500, completion_tokens: 40, cost: 0.000033 },
    });
    const provider = new OpenRouterProvider();
    const resp = await provider.complete(baseRequest());
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    const sent = JSON.parse(String(calls[0]?.init.body));
    expect(sent.model).toBe('deepseek/deepseek-v4.1-flash');
    expect(sent.tool_choice).toBe('auto');
    expect(sent.max_tokens).toBe(4096);
    expect(sent.usage).toEqual({ include: true });
    expect(sent.messages[0]).toEqual({ role: 'system', content: 'You are Seat 0.' });
    expect(sent.messages[1]).toEqual({ role: 'user', content: 'Vote now.' });
    expect(sent.tools[0].function.name).toBe('vote_player');
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer test-key-never-logged');
    expect(resp.text).toBe('I vote for seat 1.');
    expect(resp.toolCalls).toEqual([{ id: 'call-1', name: 'vote_player', arguments: { target_id: 1 } }]);
    expect(resp.usage).toEqual({ inputTokens: 500, outputTokens: 40 });
    expect(resp.costUsd).toBeCloseTo(0.000033, 10);
    expect(resp.stopReason).toBe('tool_calls');
  });

  it('converts assistant tool calls and tool results back to wire format', async () => {
    const { calls } = stubFetch({
      choices: [{ message: { content: '', tool_calls: [] }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    });
    const provider = new OpenRouterProvider();
    await provider.complete(
      baseRequest({
        transcript: [
          { role: 'user', content: 'Vote now.' },
          { role: 'assistant', content: 'Voting.', toolCalls: [{ id: 'c1', name: 'vote_player', arguments: { target_id: 2 } }] },
          { role: 'tool', toolCallId: 'c1', content: 'ok: voted for seat 2' },
        ],
      }),
    );
    const sent = JSON.parse(String(calls[0]?.init.body));
    expect(sent.messages[2]).toEqual({
      role: 'assistant',
      content: 'Voting.',
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'vote_player', arguments: '{"target_id":2}' } }],
    });
    expect(sent.messages[3]).toEqual({ role: 'tool', tool_call_id: 'c1', content: 'ok: voted for seat 2' });
  });

  it('falls back to catalog pricing when usage.cost is absent', async () => {
    stubFetch({
      choices: [{ message: { content: 'hi', tool_calls: [] }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 },
    });
    const provider = new OpenRouterProvider();
    const resp = await provider.complete(baseRequest());
    // DeepSeek 0.05 in + 0.20 out per 1M tokens.
    expect(resp.costUsd).toBeCloseTo(0.25, 10);
  });

  it('returns empty arguments for malformed tool-call JSON instead of throwing', async () => {
    stubFetch({
      choices: [
        {
          message: {
            content: '',
            tool_calls: [{ id: 'call-9', function: { name: 'vote_player', arguments: '{not json' } }],
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    });
    const provider = new OpenRouterProvider();
    const resp = await provider.complete(baseRequest());
    expect(resp.toolCalls).toEqual([{ id: 'call-9', name: 'vote_player', arguments: {} }]);
  });

  it('throws a key-free error on a non-200 response', async () => {
    stubFetch({ error: { message: 'insufficient credits', code: 402 } }, false, 402, 'Payment Required');
    const provider = new OpenRouterProvider();
    await expect(provider.complete(baseRequest())).rejects.toThrow('OpenRouter API error: 402');
    await expect(provider.complete(baseRequest())).rejects.not.toThrow('test-key-never-logged');
  });

  it('knows the five-model lineup with prices', () => {
    expect(Object.keys(OPENROUTER_MODELS)).toEqual([
      'deepseek/deepseek-v4.1-flash',
      'anthropic/claude-haiku-5.5',
      'meta/muse-spark-1.3-contributor',
      'openai/gpt-5.6-luna',
      'google/gemini-3.8-flash',
    ]);
  });
});
