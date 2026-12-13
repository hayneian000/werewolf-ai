# Contributing to werewolf-ai

Thanks for your interest. Small, focused pull requests are the easiest to
review and merge.

## Getting started

Prerequisites: Node.js 20 (see `.nvmrc`) and npm 9+.

```bash
npm install
npm test        # run the full test suite
npm run build   # runs tsc --noEmit
```

To run a mock game with no network and no spend, use the driver tests
(`tests/driver.test.ts`) as the example: the mock provider plays a full
game deterministically.

To run a live game with your own OpenRouter key (BYOK):

```bash
OPENROUTER_API_KEY=sk-or-... python3 scripts/run-live.py spike
OPENROUTER_API_KEY=sk-or-... python3 scripts/run-live.py game
```

A live game costs a few cents and is capped by a $2.00 cost fuse. Never
commit a key, and never put one on the command line.

## Code requirements

- `npx tsc --noEmit` must pass with zero errors.
- `npm test` must pass (all tests green).
- Mock-first for provider and LLM tests; live-key testing is a
  documented gate, never a blocker.
- Game logic lives in `src/engine/` (pure functions, no network). The
  engine is the stable core: agent and UI work must not redesign it. If
  your work seems to need an engine change, the abstraction leaked - fix
  the abstraction, not the caller.
- `docs/` is the system of record. Keep plan docs current in the same
  branch as the code they describe.
- No em dashes in docs or code comments. Use plain hyphens.
- Provider error text must go through `redactProviderErrorText` in
  `src/agents/openrouter.ts` before it is thrown, logged, or saved.
  Raw provider errors can embed key IDs in URLs.

## Branch and PR workflow

- Create feature branches from `main`. Do not commit directly to `main`.
- Open a PR with: summary of changes, test results, rule changes (if any),
  and known deviations.
- Do not merge without explicit approval from the maintainer.
- Changes under `.github/` (CI workflows) need maintainer review; mention
  them in the PR description.
