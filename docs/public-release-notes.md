# Public release notes

Date: Dec 6, 2026. Audit before the first push that includes live
games (003-005) and the leaderboard. The repo is already public at
https://github.com/hayneian000/werewolf-ai, main at commit 4b058fa;
this audit prepares the next push to the same standards as the
Axis and Allies repo (hayneian000/axis-allies-ai).

## Secrets sweep

Searched the whole tree (src, scripts, tests, docs, runs, package
files) and the already-pushed commits for API keys, key IDs, tokens,
passwords, personal emails, phone numbers, and credential material,
plus provider error strings in runs/*.json that could embed a key ID
or a URL with an id in it.

- No real keys, tokens, emails, or phone numbers anywhere. Only hits
  were test fixtures: `'test-key-never-logged'` in
  tests/openrouter.test.ts:11 (a fake key, and the test asserts the
  Authorization header is `Bearer <redacted>` in the log path), and
  `SECRET_WOLF_PLAN_XYZ` in scripts/live-run.ts (a deliberate
  isolation-test string, not a secret).
- No provider URLs or key IDs in any runs/*.json. No 402 or
  statusReason strings in any saved record. All per-seat error counts
  in the 5 game records are 0 for provider errors.
- No personal details remain in docs, README, AGENTS, src, scripts,
  or tests: the spec and phase 1 notes used to name the maintainer by
  first name; those are now "the maintainer". The public GitHub
  username hayneian000 is the repo owner and stays.

## What was fixed at the source

1. **Provider errors redacted in the adapter (the Nov 27 lesson).**
   The Axis and Allies league learned on Nov 27, 2026 that an
   OpenRouter 402 error body can embed a key ID inside a URL, and
   that ID reached a pushed game record. In this repo,
   src/agents/openrouter.ts used to throw the raw provider error body
   (up to 500 chars) and the raw json.error.message. Those errors were
   only printed to the console, never saved to runs/*.json, but the
   shape was the same hole. Fixed: `redactProviderErrorText()` in
   src/agents/openrouter.ts strips every URL, every sk- / sk-or- /
   sk-ant- token, and long hex IDs before the error is thrown, and
   both throw sites use it. Tests in tests/openrouter.test.ts prove
   a fake key ID in a 402 error URL and raw key material in a JSON
   error message are both redacted, and that a plain error message
   stays readable.
2. **Local-only runner replaced.** scripts/run-live.py used to import
   from the maintainer's local connector setup and call a local
   key-info script: it would not work for anyone else, and the push
   script collects every file, so it would have been pushed as-is.
   The maintainer's version now lives outside the repo
   (traction/run-live-local.py), and scripts/run-live.py is a generic
   BYOK launcher that reads OPENROUTER_API_KEY from the environment
   only. scripts/live-run.ts documents the same. Modes are now spike
   and game; the one-off spike2/spike3 modes are retired.
3. **Internal paths removed from public docs.** AGENTS.md used to
   point at the maintainer's local push script path. It now describes
   the standard branch and PR flow and notes the maintainer's local
   push tooling lives outside the repo.
4. **README and spec brought current.** README said Phase 2, no live
   calls, no network, Phase 2 local only. It now states Phase 3, the
   5-game batch, the leaderboard, the Provisional flag, costs, and how
   to run a live game. The spec status line said no build started; it
   now records the built state. package.json description was Phase 1
   only; it now describes the whole project.
5. **Missing public files added, mirroring axis-allies-ai.** LICENSE
   (MIT, same as package.json declares), SECURITY.md (BYOK handling
   and the redaction rule), CONTRIBUTING.md, CODE_OF_CONDUCT.md
   (Contributor Covenant, same text as the sibling repo), .nvmrc
   (Node 20), .github/workflows/ci.yml (npm ci, tsc, tests on push
   to main and on PRs), .github/PULL_REQUEST_TEMPLATE.md, and
   .github/ISSUE_TEMPLATE/bug_report.md.
6. **Dependency made explicit.** scripts/ run through vite-node, which
   was only a transitive dependency of vitest. vite-node is now a
   direct devDependency in package.json and package-lock.json.
7. **.gitignore hardened.** Added .env, .env.*, and *.log alongside
   node_modules/ and dist/. runs/ is intentionally NOT ignored: the
   game records and leaderboard are the public proof, same as the
   sibling repo's data/.

## Engine check

src/engine/ is byte-identical to the pushed commit 4b058fa (verified
with git hash-object against the pushed tree). Agent work did not
redesign the engine.

## Still open

- **CI is new and untested until the push.** .github/workflows/ci.yml
  mirrors the sibling repo's CI, but no run has happened in this repo
  yet. The first push will show whether it is green. Workflow changes
  need maintainer review.
- **The live runner hardcodes the next game.** scripts/live-run.ts
  has GAME_ID w-20261206-005 and the game 005 seat rotation baked in.
  Bump GAME_ID, GAME_ROLES, and GAME_MODELS before the next live game.
- **Vote length failures persist at the 1024 cap.** 18 vote length
  failures at the cap across games 003-005 (see docs/leaderboard.md).
  Raising the cap to 2048 is the open decision for the next batch.
- **Phase notes keep their dated status lines.** docs/phase2-notes.md,
  docs/phase3-spike-notes.md, and the fix and game notes say "Local
  only, no GitHub push" as of the day they were written. Those are
  historical records of the state at writing, not current claims; the
  living docs (README, AGENTS.md, spec) are current.
- **Already-pushed files this push overwrites.** The authd version of
  scripts/run-live.py and the old AGENTS.md push note are already on
  GitHub main at 4b058fa. They contain internal setup paths, not
  secrets. This push replaces both.
