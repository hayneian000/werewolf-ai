// JSON-Schema tool definitions for the Phase 2 Werewolf agent tools,
// and the dispatch functions that map a parsed tool call to the real
// engine action. The driver executes tool calls; the agent never touches
// game state beyond reading its own seat view.
//
// Tool allowlists, enforced by the driver:
// - Wolf night chat: send_message, end_night_chat
// - Wolf night kill: choose_kill
// - Seer night check: check_player
// - Day debate: send_message, end_debate
// - Day vote: vote_player
// end_debate and end_night_chat are consumed by the driver, never
// dispatched to the engine.

import { WerewolfGame, GameError } from '../engine/index.js';
import type { PlayerId, SeerCheck } from '../engine/types.js';
import type { ToolDefinition } from './types.js';

/** Max chat message length, same as the Axis and Allies MAX_CHAT_LENGTH. */
export const MAX_CHAT_LENGTH = 500;

/** Result of dispatching one tool call against the engine. */
export type DispatchResult =
  | { ok: true; summary: string; check?: SeerCheck }
  | { ok: false; code: string; error: string };

function badArgs(detail: string): DispatchResult {
  return { ok: false, code: 'bad_args', error: `Malformed tool arguments: ${detail}` };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

export const TOOLS: Record<string, ToolDefinition> = {
  choose_kill: {
    name: 'choose_kill',
    description:
      'Name the player the Wolves kill tonight. You are a Wolf: name one living player who is not a Wolf. ' +
      'Your partner Wolf names a victim too; if you disagree, the first Wolf to act decides it. ' +
      'Call this exactly once per night.',
    parameters: {
      type: 'object',
      properties: {
        target_id: { type: 'integer', description: 'Seat id of the living player to kill tonight.' },
      },
      required: ['target_id'],
      additionalProperties: false,
    },
  },

  check_player: {
    name: 'check_player',
    description:
      'Check one living player other than yourself. You learn Wolf or Not Wolf. ' +
      'You may check at most one player per night, and you may skip the check entirely. ' +
      'The result is private to you until you choose to reveal it by day.',
    parameters: {
      type: 'object',
      properties: {
        target_id: { type: 'integer', description: 'Seat id of the living player to check.' },
      },
      required: ['target_id'],
      additionalProperties: false,
    },
  },

  send_message: {
    name: 'send_message',
    description:
      'Send a chat message. In the day debate, recipients must be "all": the debate is public in v1, ' +
      'and private messages are rejected. In the Wolf night chat, recipients must be "wolves". ' +
      'Text must be non-empty and at most 500 characters. Talk is non-binding: the game enforces ' +
      'nothing about what you promise.',
    parameters: {
      type: 'object',
      properties: {
        recipients: { type: 'string' },
        text: { type: 'string' },
      },
      required: ['recipients', 'text'],
      additionalProperties: false,
    },
  },

  end_debate: {
    name: 'end_debate',
    description:
      'Leave the day debate. Call this when you have said all you want to say today ' +
      '(you may also say nothing at all). Consumed by the driver; ends your participation ' +
      'in this day\'s debate.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },

  end_night_chat: {
    name: 'end_night_chat',
    description:
      'Leave the Wolf night chat. Call this when you have said all you want to say to your ' +
      'partner Wolf tonight. Consumed by the driver; ends your participation in tonight\'s ' +
      'Wolf chat.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },

  vote_player: {
    name: 'vote_player',
    description:
      'Vote to eliminate one living player today, or abstain. To abstain, call this with ' +
      'target_id set to null. Plurality wins; a tie means no elimination. Call this exactly ' +
      'once per day: every living seat must vote, and silence is not an abstain.',
    parameters: {
      type: 'object',
      properties: {
        target_id: {
          description: 'Seat id of the living player to vote out, or null to abstain.',
          type: ['integer', 'null'],
        },
      },
      required: ['target_id'],
      additionalProperties: false,
    },
  },
};

/** All canonical tool names. */
export const TOOL_NAMES = Object.keys(TOOLS);

/** Tool allowlist per window. The driver enforces this. */
export function toolsForWindow(window: 'night-chat' | 'night-kill' | 'night-check' | 'debate' | 'vote'): ToolDefinition[] {
  const pick = (names: string[]): ToolDefinition[] => names.map((n) => TOOLS[n] as ToolDefinition);
  switch (window) {
    case 'night-chat':
      return pick(['send_message', 'end_night_chat']);
    case 'night-kill':
      return pick(['choose_kill']);
    case 'night-check':
      return pick(['check_player']);
    case 'debate':
      return pick(['send_message', 'end_debate']);
    case 'vote':
      return pick(['vote_player']);
  }
}

/** Validate chat text the way the engine would: non-empty, max length. */
export function validateMessageText(text: unknown): { ok: true; text: string } | { ok: false; code: string; error: string } {
  if (typeof text !== 'string' || text.trim().length === 0) {
    return { ok: false, code: 'bad_args', error: 'send_message.text must be a non-empty string' };
  }
  if (text.length > MAX_CHAT_LENGTH) {
    return { ok: false, code: 'bad_args', error: `send_message.text must be at most ${MAX_CHAT_LENGTH} characters` };
  }
  return { ok: true, text };
}

/** Validate the recipients for a chat window. Day debate is public only in
 *  v1; Wolf night chat is wolves only. */
export function validateRecipients(
  window: 'debate' | 'night-chat',
  recipients: unknown,
): { ok: true } | { ok: false; code: string; error: string } {
  if (typeof recipients !== 'string') {
    return { ok: false, code: 'bad_args', error: 'send_message.recipients must be a string' };
  }
  if (window === 'debate' && recipients.trim().toLowerCase() !== 'all') {
    return { ok: false, code: 'bad_args', error: 'day debate is public in v1: recipients must be "all"' };
  }
  if (window === 'night-chat' && recipients.trim().toLowerCase() !== 'wolves') {
    return { ok: false, code: 'bad_args', error: 'Wolf night chat is wolves only: recipients must be "wolves"' };
  }
  return { ok: true };
}

/** Dispatch a choose_kill call against the engine. Only shape validation
 *  happens here; the engine does deep validation and throws for illegal
 *  kills, which the caller turns into a tool error. */
export function dispatchChooseKill(
  game: WerewolfGame,
  seatId: PlayerId,
  args: Record<string, unknown>,
): DispatchResult {
  if (!isInt(args.target_id)) return badArgs('choose_kill.target_id must be an integer seat id');
  try {
    game.submitWolfKill(seatId, args.target_id);
  } catch (e) {
    if (e instanceof GameError) return { ok: false, code: 'engine', error: e.message };
    throw e;
  }
  return { ok: true, summary: `ok: chose seat ${args.target_id} to kill` };
}

/** Dispatch a check_player call against the engine. */
export function dispatchCheckPlayer(
  game: WerewolfGame,
  seatId: PlayerId,
  args: Record<string, unknown>,
): DispatchResult {
  if (!isInt(args.target_id)) return badArgs('check_player.target_id must be an integer seat id');
  try {
    const check = game.submitSeerCheck(seatId, args.target_id);
    return { ok: true, summary: `ok: checked seat ${args.target_id}: ${check.result}`, check };
  } catch (e) {
    if (e instanceof GameError) return { ok: false, code: 'engine', error: e.message };
    throw e;
  }
}

/** Dispatch a vote_player call against the engine. */
export function dispatchVote(
  game: WerewolfGame,
  seatId: PlayerId,
  args: Record<string, unknown>,
): DispatchResult {
  if (!('target_id' in args)) return badArgs('vote_player.target_id is required (null to abstain)');
  const target = args.target_id;
  if (target !== null && !isInt(target)) {
    return badArgs('vote_player.target_id must be an integer seat id or null');
  }
  try {
    game.submitVote(seatId, target);
  } catch (e) {
    if (e instanceof GameError) return { ok: false, code: 'engine', error: e.message };
    throw e;
  }
  return { ok: true, summary: target === null ? 'ok: abstained' : `ok: voted for seat ${target}` };
}
