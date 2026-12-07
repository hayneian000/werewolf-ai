// Shared types for the Phase 2 agent package.
// Shape follows the Axis and Allies agent package (agents/types.ts) where
// it fits: provider interface, transcript, tool definitions, usage.
// Werewolf-specific: no phases, no purchases, no combat. The tools are
// choose_kill, check_player, send_message, end_debate, end_night_chat,
// vote_player.

import type { PlayerId } from '../engine/types.js';

/** LLM providers. Only 'mock' is implemented in Phase 2. Real adapters
 *  (OpenRouter, Anthropic, OpenAI, Meta) are a later phase; the interface
 *  is kept compatible with the Axis and Allies ProviderAdapter shape. */
export type ProviderId = 'mock' | 'openrouter' | 'anthropic' | 'openai' | 'meta';

/** One seat at the table. All Phase 2 seats are AI-driven. */
export interface SeatConfig {
  seatId: PlayerId;
  /** Model label for the record, e.g. 'Gemini 3.8 Flash'. Mock seats use
   *  a label like 'mock-wolf' so the record shows which seat is which. */
  model: string;
  /** Provider id. Phase 2 only runs 'mock'. */
  provider?: ProviderId;
}

/** Provider-agnostic conversation transcript. Adapters translate this to
 *  wire format. */
export type TranscriptMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string };

/** A tool the agent may call. `parameters` is a JSON Schema object. */
export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** One tool call requested by the model. */
export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** Token counts for a single provider round-trip. */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

/** Chat-window token accounting for one seat. */
export interface ChatUsage extends TokenUsage {
  calls: number;
}

export function emptyChatUsage(): ChatUsage {
  return { inputTokens: 0, outputTokens: 0, calls: 0 };
}

/** Accumulated usage for one seat across a game. */
export interface SeatUsage extends TokenUsage {
  calls: number;
  /** Tool calls rejected by engine validation. */
  errors: number;
  /** Day debate breakout. Charged only for round-trips that produced at
   *  least one accepted send_message or an end_debate. Fully-rejected
   *  round-trips cost no budget, but still count in the totals above. */
  debate: ChatUsage;
  /** Wolf night-chat breakout. Same charging rule, with end_night_chat. */
  nightChat: ChatUsage;
  /** Cost in USD. Always 0 in Phase 2: the mock provider is free, and
   *  no live provider exists yet. Labelled mock in the record. */
  costUsd: number;
  /** True when every call in this usage came from the mock provider. */
  mock: boolean;
}

export function emptySeatUsage(mock: boolean): SeatUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    calls: 0,
    errors: 0,
    debate: emptyChatUsage(),
    nightChat: emptyChatUsage(),
    costUsd: 0,
    mock,
  };
}

/** Single round-trip request to a provider. */
export interface CompleteRequest {
  apiKey: string;
  model: string;
  system: string;
  transcript: TranscriptMessage[];
  tools: ToolDefinition[];
  maxTokens?: number;
}

/** Single round-trip response from a provider. */
export interface CompleteResponse {
  text: string;
  toolCalls: ToolCall[];
  usage: TokenUsage;
  stopReason: string;
  /** Cost in USD for this round-trip, when the provider reports it.
   *  OpenRouter reports it in usage.cost; other providers leave it
   *  undefined and the caller falls back to priced token counts or 0. */
  costUsd?: number;
}

/** Common interface every provider adapter implements.
 *  Implementations MUST NOT log or persist apiKey; it is passed per call only. */
export interface ProviderAdapter {
  id: ProviderId;
  label: string;
  complete(req: CompleteRequest): Promise<CompleteResponse>;
}

/** Where a chat message was said. 'public' is the day debate, visible to
 *  every living seat. 'wolves' is the Wolf night chat, visible only to
 *  living Wolves. */
export type ChatChannel = 'public' | 'wolves';

/** One chat message, as recorded in the debate ledger. */
export interface ChatMessage {
  seq: number;
  round: number;
  channel: ChatChannel;
  senderId: PlayerId;
  text: string;
  /** Tokens (in+out) of the provider round-trip that produced this message.
   *  When one call yields several messages each carries the call's full
   *  count: do NOT sum this column; ledger spend is authoritative. */
  tokens: number;
}

/** One tool-call outcome, recorded into the agent's history by the driver
 *  after it executes the batch from an act() call. */
export interface ToolResultRecord {
  /** Matches the `id` of the ToolCall this result answers. */
  toolCallId: string;
  ok: boolean;
  /** Short human-readable summary, e.g. `ok: chose seat 3 to kill`. */
  summary: string;
}

/** Why one provider round-trip did not produce a valid expected tool call.
 *  'success' is only used when a diagnostic is built for a call that did
 *  work; diagnostics stored in a record are normally the failures. */
export type AttemptOutcome =
  | 'success'
  | 'no_tool_call'
  | 'wrong_tool'
  | 'rejected'
  | 'malformed_args'
  | 'error';

/** One diagnosed provider attempt. This is what was missing for game
 *  w-20261206-001 seat 5: 4 vote attempts, 0 recorded errors, and no way
 *  to tell a text-only reply from a malformed tool call from a reply
 *  that hit the output cap. A diagnostic records, per attempt, the raw
 *  text (truncated), the tool calls present (names and args, or none),
 *  the finish reason, and the token usage, so the cause is in the record.
 *  Text is truncated to 500 chars: enough to see a reasoning tail or a
 *  bare claim, never a full transcript. No API key or prompt is stored. */
export interface AttemptDiagnostic {
  step: string;
  round: number;
  seatId: number;
  attempt: number;
  model: string;
  outcome: AttemptOutcome;
  textPreview: string;
  toolCalls: Array<{ name: string; arguments: Record<string, unknown> }>;
  finishReason: string;
  inputTokens: number;
  outputTokens: number;
  costUsd?: number;
  error?: string;
}

export const MAX_DIAGNOSTIC_TEXT_CHARS = 500;

export function truncateDiagnosticText(text: string): string {
  if (text.length <= MAX_DIAGNOSTIC_TEXT_CHARS) return text;
  return `${text.slice(0, MAX_DIAGNOSTIC_TEXT_CHARS)}... [truncated]`;
}

/** Classify one act() round-trip against the tool the driver expected.
 *  Pass dispatchCode when the expected tool was present but dispatch
 *  rejected it ('bad_args' means malformed args, anything else is a
 *  rejection by the engine). */
export function buildAttemptDiagnostic(args: {
  step: string;
  round: number;
  seatId: number;
  attempt: number;
  model: string;
  expectedTool: string;
  text: string;
  toolCalls: ToolCall[];
  finishReason: string;
  inputTokens: number;
  outputTokens: number;
  costUsd?: number;
  dispatchCode?: string;
  dispatchError?: string;
}): AttemptDiagnostic {
  const { expectedTool, toolCalls } = args;
  const expected = toolCalls.find((tc) => tc.name === expectedTool);
  let outcome: AttemptOutcome;
  let error: string | undefined;
  if (expected) {
    if (args.dispatchCode) {
      outcome = args.dispatchCode === 'bad_args' ? 'malformed_args' : 'rejected';
      error = `[${args.dispatchCode}] ${args.dispatchError ?? args.dispatchCode}`;
    } else {
      outcome = 'success';
    }
  } else if (toolCalls.length === 0) {
    outcome = 'no_tool_call';
  } else {
    outcome = 'wrong_tool';
    error = `expected ${expectedTool}, got ${toolCalls.map((tc) => tc.name || '(empty name)').join(', ')}`;
  }
  return {
    step: args.step,
    round: args.round,
    seatId: args.seatId,
    attempt: args.attempt,
    model: args.model,
    outcome,
    textPreview: truncateDiagnosticText(args.text ?? ''),
    toolCalls: toolCalls.map((tc) => ({ name: tc.name, arguments: tc.arguments })),
    finishReason: args.finishReason ?? 'unknown',
    inputTokens: args.inputTokens,
    outputTokens: args.outputTokens,
    ...(args.costUsd !== undefined ? { costUsd: args.costUsd } : {}),
    ...(error ? { error } : {}),
  };
}
