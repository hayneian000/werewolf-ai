// One LLM seat at the table. Builds prompts ONLY from its own SeatView
// (already filtered by the engine for the isolation invariant) and the
// chat messages visible to it. It has no access path to other agents'
// histories, system prompts, or private messages. The driver (not this
// class) executes tool calls against the engine.

import type { SeatView, PlayerId } from '../engine/types.js';
import {
  buildDebatePrompt,
  buildNightChatPrompt,
  buildNightCheckPrompt,
  buildNightKillPrompt,
  buildSystemPrompt,
  buildVotePrompt,
} from './prompts.js';
import { toolsForWindow } from './tools.js';
import {
  emptyChatUsage,
  emptySeatUsage,
  type ChatMessage,
  type CompleteRequest,
  type ProviderAdapter,
  type SeatUsage,
  type ToolCall,
  type ToolDefinition,
  type ToolResultRecord,
  type TranscriptMessage,
} from './types.js';

/** Default history window: the last 4 transcript turns per seat. */
export const DEFAULT_HISTORY_WINDOW_TURNS = 4;

/**
 * Output cap for single-tool decision acts: vote, night kill, night
 * check. A decision act needs one tool call of about 20-50 tokens, so
 * it does not need the 4096-token default.
 *
 * Why 1024, and why it can still fail: games 001 and 002 proved
 * DeepSeek vote attempts can burn a full 4096-token call on reasoning
 * and return no tool call (finishReason 'length', outputTokens exactly
 * 4096), then succeed on a retry. A lower cap bounds that waste: a
 * failed vote attempt can cost at most 1024 output tokens instead of
 * 4096. The observed successful live vote used 501 output tokens
 * (spike 2, DeepSeek), so 1024 gives about 2x headroom over a known
 * success, and the mock uses 20.
 *
 * Starvation risk: a low cap can starve a reasoning model's budget and
 * return empty content with no error (the Meta Model API quirk in the
 * Axis and Allies notes: a cap below the reasoning budget yields HTTP
 * 200, finish_reason 'stop', zero content). OpenRouter counts reasoning
 * tokens in completion tokens, so the same shape applies here. If a
 * model needs more than 1024 reasoning tokens to decide, it will hit
 * the cap and fail that attempt. That failure is visible in the
 * diagnostics: outcome 'no_tool_call', finishReason 'length',
 * outputTokens exactly 1024. If game 003 shows repeated length
 * failures at 1024, raise this to 2048 (still half the old waste).
 * Debate and night chat keep the 4096 default: they need real text.
 */
export const DECISION_MAX_TOKENS = 1024;

export class MissingApiKeyError extends Error {
  readonly seatId: PlayerId;
  constructor(seatId: PlayerId) {
    super(`No API key available for seat ${seatId}.`);
    this.name = 'MissingApiKeyError';
    this.seatId = seatId;
  }
}

export interface AgentOptions {
  seatId: PlayerId;
  provider: ProviderAdapter;
  model: string;
  getApiKey: () => string | null;
  maxTokens?: number;
  /**
   * How many recent transcript turns to keep in the seat's private history.
   * A "turn" is one act() round-trip: its response plus the tool results
   * the driver records for it. Older turns are dropped from the front,
   * whole, so every assistant tool_calls entry stays paired with its tool
   * responses, which provider APIs require.
   */
  historyWindowTurns?: number;
}

export interface ActResult {
  toolCalls: ToolCall[];
  text: string;
  /** Provider finish reason for THIS act call, e.g. 'tool_calls', 'stop',
   *  or 'length' when the output cap was hit before a tool call. This is
   *  the field that would have diagnosed game w-20261206-001 seat 5. */
  stopReason: string;
  /** Token usage consumed by THIS act call (the accumulated total is on `usage`). */
  usage: SeatUsage;
}

export class WerewolfAgent {
  private readonly seatId: PlayerId;
  private readonly provider: ProviderAdapter;
  private readonly model: string;
  private readonly getApiKey: () => string | null;
  private readonly maxTokens?: number;
  private readonly historyWindowTurns: number;
  /** Private conversation memory for THIS seat only. Never exposed. */
  private history: TranscriptMessage[] = [];
  private turnSizes: number[] = [];
  private totalUsage: SeatUsage;

  constructor(opts: AgentOptions) {
    this.seatId = opts.seatId;
    this.provider = opts.provider;
    this.model = opts.model;
    this.getApiKey = opts.getApiKey;
    this.maxTokens = opts.maxTokens;
    this.historyWindowTurns = opts.historyWindowTurns ?? DEFAULT_HISTORY_WINDOW_TURNS;
    this.totalUsage = emptySeatUsage(opts.provider.id === 'mock');
  }

  /** Drop transcript turns older than the window, whole turns from the
   *  front. Called at the start of every act(), before the fresh prompt
   *  is appended. */
  private trimHistory(): void {
    const w = this.historyWindowTurns;
    if (w <= 0) return; // 0 (or negative) = unbounded
    let drop = 0;
    while (this.turnSizes.length > w) drop += this.turnSizes.shift() as number;
    if (drop > 0) this.history.splice(0, drop);
  }

  /** Shared single-round-trip implementation behind every act method:
   *  build the prompt from the seat's own inputs, send it, and file the
   *  response in the private history. Tool results are recorded afterwards
   *  by the driver via recordToolResults.
   *
   *  maxTokensOverride, when given, wins over the agent-wide maxTokens
   *  (which the live runner sets to 4096). Decision acts pass
   *  DECISION_MAX_TOKENS here so a vote still gets the low cap even
   *  when the agent was built with maxTokens 4096. Debate and night
   *  chat pass nothing and keep the agent-wide / provider default. */
  private async complete(
    userPrompt: string,
    tools: ToolDefinition[],
    maxTokensOverride?: number,
  ): Promise<ActResult> {
    // The mock provider needs no key. Every real provider does.
    const apiKey = this.getApiKey();
    if (!apiKey && this.provider.id !== 'mock') throw new MissingApiKeyError(this.seatId);

    this.trimHistory();
    const historyBefore = this.history.length;
    const system = buildSystemPrompt(this.seatId, this.model);
    const transcript: TranscriptMessage[] = [...this.history, { role: 'user', content: userPrompt }];
    const delta: SeatUsage = emptySeatUsage(this.provider.id === 'mock');

    const maxTokens = maxTokensOverride ?? this.maxTokens;
    const req: CompleteRequest = {
      apiKey: apiKey ?? 'mock-key',
      model: this.model,
      system,
      transcript,
      tools,
      ...(maxTokens !== undefined ? { maxTokens } : {}),
    };
    const resp = await this.provider.complete(req);
    delta.inputTokens += resp.usage.inputTokens;
    delta.outputTokens += resp.usage.outputTokens;
    delta.calls += 1;
    // Cost accounting: live providers report costUsd per round-trip
    // (OpenRouter returns it in usage.cost). Mock providers report none,
    // so the total stays 0 and the record stays labelled mock.
    delta.costUsd += resp.costUsd ?? 0;

    const assistantMsg: TranscriptMessage = { role: 'assistant', content: resp.text };
    if (resp.toolCalls.length > 0) assistantMsg.toolCalls = resp.toolCalls;
    this.history.push(assistantMsg);
    this.turnSizes.push(this.history.length - historyBefore);

    this.totalUsage.inputTokens += delta.inputTokens;
    this.totalUsage.outputTokens += delta.outputTokens;
    this.totalUsage.calls += delta.calls;
    this.totalUsage.costUsd += delta.costUsd;

    return { toolCalls: resp.toolCalls, text: resp.text, stopReason: resp.stopReason, usage: { ...delta } };
  }

  /** Model label for diagnostics, e.g. 'DeepSeek V4.1 Flash'. */
  getModel(): string {
    return this.model;
  }

  /** Wolf night chat: talk privately with the partner Wolf. */
  async nightChatAct(view: SeatView, wolfChat: ChatMessage[], budgetRemaining: number): Promise<ActResult> {
    return this.complete(
      buildNightChatPrompt(view, wolfChat, budgetRemaining),
      toolsForWindow('night-chat'),
    );
  }

  /** Wolf night kill: name tonight's victim. Single-tool decision:
   *  capped at DECISION_MAX_TOKENS, see the constant above. */
  async nightKillAct(view: SeatView, wolfChat: ChatMessage[]): Promise<ActResult> {
    return this.complete(buildNightKillPrompt(view, wolfChat), toolsForWindow('night-kill'), DECISION_MAX_TOKENS);
  }

  /** Seer night check: check one living player. Single-tool decision:
   *  capped at DECISION_MAX_TOKENS, see the constant above. */
  async nightCheckAct(view: SeatView): Promise<ActResult> {
    return this.complete(buildNightCheckPrompt(view), toolsForWindow('night-check'), DECISION_MAX_TOKENS);
  }

  /** Day debate: public talk before the vote. */
  async debateAct(view: SeatView, publicMessages: ChatMessage[], budgetRemaining: number): Promise<ActResult> {
    return this.complete(
      buildDebatePrompt(view, publicMessages, budgetRemaining),
      toolsForWindow('debate'),
    );
  }

  /** Day vote: vote one living player out, or abstain. Single-tool
   *  decision: capped at DECISION_MAX_TOKENS, see the constant above.
   *  The cap is per-act and wins over the agent-wide maxTokens, so a
   *  live runner built with maxTokens 4096 still sends 1024 here. */
  async voteAct(view: SeatView, publicMessages: ChatMessage[]): Promise<ActResult> {
    return this.complete(buildVotePrompt(view, publicMessages), toolsForWindow('vote'), DECISION_MAX_TOKENS);
  }

  /** Charge tokens against the day-debate budget breakout. Called by the
   *  debate driver only for round-trips that produced at least one accepted
   *  send_message or an end_debate. Fully-rejected round-trips cost no
   *  budget (they still count in the totals above). */
  chargeDebate(inputTokens: number, outputTokens: number): void {
    this.totalUsage.debate.inputTokens += inputTokens;
    this.totalUsage.debate.outputTokens += outputTokens;
    this.totalUsage.debate.calls += 1;
  }

  /** Charge tokens against the Wolf night-chat budget breakout. Same
   *  charging rule, with end_night_chat. */
  chargeNightChat(inputTokens: number, outputTokens: number): void {
    this.totalUsage.nightChat.inputTokens += inputTokens;
    this.totalUsage.nightChat.outputTokens += outputTokens;
    this.totalUsage.nightChat.calls += 1;
  }

  /** Token usage accumulated across all act() calls for this seat. */
  get usage(): SeatUsage {
    return {
      ...this.totalUsage,
      debate: { ...this.totalUsage.debate },
      nightChat: { ...this.totalUsage.nightChat },
    };
  }

  /** Record the outcomes of this seat's own tool calls into the private
   *  history as `{role:'tool'}` messages. The driver calls this after
   *  executing each batch. Two purposes: provider APIs require every
   *  assistant `tool_calls` entry to have a matching tool response, and
   *  the model sees what succeeded and why rejections happened before its
   *  next act(). */
  recordToolResults(results: ToolResultRecord[]): void {
    for (const r of results) {
      this.history.push({ role: 'tool', toolCallId: r.toolCallId, content: r.summary });
    }
    if (this.turnSizes.length === 0) this.turnSizes.push(0);
    this.turnSizes[this.turnSizes.length - 1] = (this.turnSizes[this.turnSizes.length - 1] as number) + results.length;
  }

  /** Forget this seat's private conversation memory. */
  resetHistory(): void {
    this.history = [];
    this.turnSizes = [];
  }
}

/** Re-exported for drivers that only need the delta shape. */
export type { ChatMessage };
export { emptyChatUsage };
