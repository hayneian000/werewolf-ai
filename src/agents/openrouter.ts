// OpenRouter provider adapter for Werewolf agents.
// OpenAI-compatible /chat/completions endpoint, one model per seat.
// Shape follows the Axis and Allies OpenAI-compatible adapter
// (agents/providers/openai.ts): system + transcript messages, tools in
// OpenAI function format, tool_choice auto, max_tokens cap, usage with
// cost from usage.cost when OpenRouter reports it.
//
// Connector rules (see custom.openrouter CONNECTOR.md):
// - The API key is passed per call in CompleteRequest.apiKey. This class
//   never logs it, never persists it, and never puts it in an error.
// - Meta models through OpenRouter support only tool_choice "auto".
//   This adapter always sends "auto", for every model.
// - Start at 4096 max tokens: a low cap can starve a reasoning model's
//   budget and return empty content with no error.
// - usage: { include: true } so OpenRouter returns usage.cost.

import type {
  CompleteRequest,
  CompleteResponse,
  ProviderAdapter,
  ToolCall,
  TranscriptMessage,
} from './types.js';

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

/** Default output cap per round-trip. See the note above. */
export const DEFAULT_MAX_TOKENS = 4096;

/** The five-model league lineup, OpenRouter ids, with catalog prices
 *  per 1M tokens (input / output) used only as a cost fallback when
 *  OpenRouter does not report usage.cost. Prices verified Nov 24, 2026
 *  for Spark, Haiku, Luna, DeepSeek; Gemini 3.8 Flash from the league
 *  data (google/gemini-3.8-flash). */
export const OPENROUTER_MODELS = {
  'deepseek/deepseek-v4.1-flash': { label: 'DeepSeek V4.1 Flash', inPerM: 0.05, outPerM: 0.2 },
  'anthropic/claude-haiku-5.5': { label: 'Claude Haiku 5.5', inPerM: 0.1, outPerM: 0.5 },
  'meta/muse-spark-1.3-contributor': { label: 'Muse Spark 1.3 Contributor', inPerM: 0.1, outPerM: 0.2 },
  'meta/muse-spark-1.3': { label: 'Muse Spark 1.3', inPerM: 1.25, outPerM: 4.25 },
  'openai/gpt-5.6-luna': { label: 'GPT-5.6 Luna', inPerM: 0.2, outPerM: 1.2 },
  'google/gemini-3.8-flash': { label: 'Gemini 3.8 Flash', inPerM: 0.83, outPerM: 4.12 },
} as const;

export type OpenRouterModelId = keyof typeof OPENROUTER_MODELS;

interface WireMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

function toWireMessages(system: string, transcript: TranscriptMessage[]): WireMessage[] {
  const messages: WireMessage[] = [{ role: 'system', content: system }];
  for (const m of transcript) {
    if (m.role === 'assistant') {
      const msg: WireMessage = { role: 'assistant', content: m.content };
      if (m.toolCalls && m.toolCalls.length > 0) {
        msg.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function' as const,
          function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
        }));
      }
      messages.push(msg);
    } else if (m.role === 'tool') {
      messages.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content });
    } else {
      messages.push({ role: 'user', content: m.content });
    }
  }
  return messages;
}

/** Parse a tool-call arguments JSON string; malformed JSON becomes {}. */
function parseToolArgs(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through to {}
  }
  return {};
}

function messageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text: unknown }).text) : ''))
      .join('');
  }
  return '';
}

interface OpenRouterResponse {
  choices?: Array<{
    message?: {
      content?: unknown;
      tool_calls?: Array<{
        id?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
    finish_reason?: string;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    cost?: number;
  };
  error?: { message?: string; code?: number | string };
}

/**
 * Redact provider error text before it is thrown, logged, or saved.
 *
 * Lesson from the Axis and Allies league (Nov 27, 2026): an OpenRouter
 * 402 error body embedded a key ID inside a URL in the game's
 * statusReason, and that ID reached a pushed record before anyone
 * noticed. Provider error bodies are untrusted text: they can carry
 * URLs with key or account IDs in the path or query string, and raw
 * key material. So strip every URL, every sk- / sk-or- / sk-ant-
 * style token, and any long hex run that looks like an ID, and keep
 * only the short human-readable remainder. The HTTP status and status
 * text are kept: they are safe and are what a caller needs to act on.
 * This runs at the source, in the adapter, so no caller can
 * accidentally persist or print the raw error.
 */
export function redactProviderErrorText(text: string): string {
  let out = text;
  out = out.replace(/https?:\/\/\S+/g, '[url redacted]');
  out = out.replace(/sk-(?:or|ant)-[A-Za-z0-9_-]+/g, '[key redacted]');
  out = out.replace(/sk-[A-Za-z0-9_-]{8,}/g, '[key redacted]');
  out = out.replace(/\b(key|api[_-]?key|token)[_-]?id\b\s*[:=]\s*\S+/gi, '$1_id [redacted]');
  out = out.replace(/\b[0-9a-f]{32,}\b/gi, '[id redacted]');
  return out.trim();
}

function pricedCost(model: string, inputTokens: number, outputTokens: number): number {
  const price = (OPENROUTER_MODELS as Record<string, { inPerM: number; outPerM: number } | undefined>)[model];
  if (!price) return 0;
  return (inputTokens * price.inPerM + outputTokens * price.outPerM) / 1_000_000;
}

export class OpenRouterProvider implements ProviderAdapter {
  readonly id = 'openrouter' as const;
  readonly label = 'OpenRouter';

  async complete(req: CompleteRequest): Promise<CompleteResponse> {
    const body = {
      model: req.model,
      messages: toWireMessages(req.system, req.transcript),
      tools: req.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      })),
      // Meta endpoints support only "auto"; every other model accepts it too.
      tool_choice: 'auto',
      max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
      usage: { include: true },
    };

    const res = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${req.apiKey}`,
        'content-type': 'application/json',
        'HTTP-Referer': 'https://aiplaysboardgames.com',
        'X-Title': 'werewolf-ai',
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const snippet = redactProviderErrorText((await res.text()).slice(0, 500));
      throw new Error(`OpenRouter API error: ${res.status} ${res.statusText} - ${snippet}`.trim());
    }

    const json = (await res.json()) as OpenRouterResponse;
    if (json.error) {
      const message = redactProviderErrorText(json.error.message ?? JSON.stringify(json.error));
      throw new Error(`OpenRouter API error: ${message}`);
    }
    const choice = json.choices?.[0];
    const message = choice?.message ?? {};
    const toolCalls: ToolCall[] = (message.tool_calls ?? []).map((tc) => ({
      id: tc.id ?? '',
      name: tc.function?.name ?? '',
      arguments: parseToolArgs(tc.function?.arguments),
    }));
    const inputTokens = json.usage?.prompt_tokens ?? 0;
    const outputTokens = json.usage?.completion_tokens ?? 0;
    const costUsd =
      typeof json.usage?.cost === 'number' ? json.usage.cost : pricedCost(req.model, inputTokens, outputTokens);

    return {
      text: messageText(message.content),
      toolCalls,
      usage: { inputTokens, outputTokens },
      stopReason: choice?.finish_reason ?? 'unknown',
      costUsd,
    };
  }
}
