# Security policy

## How this repo handles your data

This repo has no backend and no server component. The engine and the mock
driver run entirely on your machine, with no network calls at all.

- **API keys (BYOK).** Live games use your own OpenRouter key. Pass it
  only as the `OPENROUTER_API_KEY` environment variable when you run
  `scripts/run-live.py`. The key is passed to the Node runner as a
  transient environment variable of the child process only. It is never
  printed, never written to a file, never logged, and never sent anywhere
  except directly to `openrouter.ai` for that run. Never put a key on the
  command line, in a `.env` file you commit, or in a GitHub issue.
- **Provider errors are redacted at the source.** `src/agents/openrouter.ts`
  strips URLs, key-like tokens, and long IDs from provider error text
  before the error is thrown, logged, or saved. A provider error body can
  embed a key ID inside a URL (this happened in the sibling Axis and
  Allies league in November 2026), so raw provider error text is never
  persisted. See `docs/public-release-notes.md` and the redaction tests
  in `tests/openrouter.test.ts`.
- **Game records** under `runs/` contain only game data: roles, messages,
  votes, token counts, and costs. They contain no keys, no prompts
  beyond the seat's own view, and no provider error bodies.

## Reporting a vulnerability

Please report security issues through GitHub's private vulnerability
reporting for this repository (Security tab, "Report a vulnerability")
if it is enabled. Otherwise, open a regular issue describing the general
problem without exploit details, and the maintainer will follow up.

Please do not post working exploits, real API keys, or other users' data
in public issues.
