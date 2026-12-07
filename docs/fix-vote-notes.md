# Fix: vote fallback instrumentation

Date: Dec 6, 2026.
Status: Fix verified offline, 72 tests green. Live spike 2 below. Local only, no GitHub push, no full game in this task.

## The gap

Game w-20261206-001, seat 5 (DeepSeek Villager): 4 vote attempts, no valid
vote_player call, 0 recorded errors, fallback to abstain. The record had
no way to tell a text-only reply from a malformed tool call from a reply
that hit the output cap. The driver only recorded a rejection when a tool
call reached dispatch; a reply with no tool call at all left nothing.

## Likely cause of the seat 5 failure (evidence, not proof)

The old record cannot prove it, which is the point of this fix. The
numbers point one way:

- Seat 5 total: 5 calls, 20,412 output tokens.
- Its 1 debate call used 4,028 output tokens (usage.debate), so the
  remaining 4 vote attempts used 16,384 output tokens.
- 16,384 is exactly 4 x 4,096, and 4,096 is the per-call max_tokens cap
  in src/agents/openrouter.ts (DEFAULT_MAX_TOKENS).
- 0 errors rules out a dispatch rejection: malformed args or an invalid
  target would have been counted as an error. That leaves a reply with
  no tool call, or a wrong tool.
- DeepSeek V4.1 Flash is reasoning-heavy, and OpenRouter counts reasoning
  tokens in completion tokens. The most plausible reading is that each
  vote attempt spent its 4,096-token budget on reasoning and returned
  text only (or nothing usable) before emitting a tool call, with
  finish_reason 'length'.

With the new diagnostics, a repeat will show it directly: per-attempt
outputTokens near 4,096, finishReason 'length', outcome 'no_tool_call',
and a text preview. If instead the cause was a text-only reply that
stopped early, the diagnostic will show finishReason 'stop' and a
small output count.

## What changed

- src/agents/types.ts: new AttemptDiagnostic type and buildAttemptDiagnostic
  helper. Per attempt: step, round, seat, attempt number, model, outcome
  (success / no_tool_call / wrong_tool / rejected / malformed_args / error),
  raw text truncated to 500 chars, tool calls present with names and args
  (or none), finish reason, input and output tokens, cost, and dispatch
  error with its code in brackets, e.g. '[bad_args] ...' or '[engine] ...'.
- src/agents/agent.ts: ActResult now carries stopReason, the provider
  finish reason for that call. Added getModel() for diagnostics.
- src/agents/record.ts: FallbackRecord gains optional diagnostics, and
  FullGameRecord gains attemptDiagnostics, the failed attempts for the
  whole game. Successful attempts are not listed; their outcome is in
  the game record itself (votes, kills, checks, messages).
- src/agents/driver.ts: every vote, kill, and check attempt is diagnosed.
  Vote and kill fallbacks carry their step diagnostics. A silent Seer
  check is diagnosed in the record even though it is not a fallback
  (the check is optional). Added onAttemptDiagnostic event and
  attemptDiagnostics on GameResult. No game rule changed, no fallback
  changed, no budget changed.
- src/agents/debate.ts: DebateLedger gains diagnostics. A turn that
  produces no accepted message and no end signal is diagnosed the same
  way, with the seat's iteration number as the attempt number.
- src/agents/index.ts: exports buildAttemptDiagnostic, AttemptDiagnostic,
  AttemptOutcome, truncateDiagnosticText.
- tests/diagnostics.test.ts: 10 new tests. Vote: text-only, long text
  truncation, wrong tool, invalid target, malformed args, empty tool
  name, valid vote (no diagnostics). Kill: silent Wolf. Check: silent
  Seer diagnosed but not a fallback. Debate: silent turn diagnosed
  in the ledger.

## Verification (offline)

- npx tsc --noEmit: clean.
- npm test: 72 passed, 0 failed (62 prior + 10 new).

## Spike 2 (live)

Run Dec 7, 2026 04:38 UTC, via scripts/run-live.py spike2. Saved as
runs/spike-summary-2.json. Hard fuse $0.50, spent $0.000563.

- Passed: 2 calls, DeepSeek V4.1 Flash, 1,294 in / 930 out tokens, 6.0s.
  Isolation checks passed, 0 failures.
- Vote call, live, with the new diagnostic: outcome 'success',
  vote_player target seat 2, finishReason 'tool_calls', 573 in / 501
  output tokens, $0.000343. The diagnostic plumbing works live, not
  just in mock tests: it recorded the tool call, the finish reason,
  and the token counts for that exact attempt.
- Debate call also succeeded (send_message, second call).
- This spike does not reproduce seat 5's failure, and it was not meant
  to: seat 5's failure was 4 attempts at the 4,096-token cap, and this
  spike's vote used 501 output tokens. What it proves is that a future
  failure will now be diagnosed: if a vote attempt hits the cap, its
  diagnostic will read outcome 'no_tool_call', finishReason 'length',
  outputTokens near 4,096.
- Key headroom after spike 2: $11.57 remaining of the $40 limit
  (spike 2 cost is inside that, $0.00056).
