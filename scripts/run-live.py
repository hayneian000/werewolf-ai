#!/usr/bin/env python3
"""Launch the Werewolf live runner with your own OpenRouter key (BYOK).

Reads OPENROUTER_API_KEY from the environment and passes it to the Node
runner only as a transient environment variable of the child process.
The key is never printed, never written to a file, and never appears in
any log. Never put the key on the command line: it would land in shell
history and process listings.

Get a key at https://openrouter.ai/settings/keys, then run:

    OPENROUTER_API_KEY=sk-or-... python3 scripts/run-live.py spike
    OPENROUTER_API_KEY=sk-or-... python3 scripts/run-live.py game

Modes: spike runs 2 cheap live calls plus offline isolation checks.
game runs exactly one full live game, under a $2.00 cost fuse.
Both write their records under runs/.

Usage: python3 scripts/run-live.py spike|game
"""
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main() -> int:
    if len(sys.argv) != 2 or sys.argv[1] not in ("spike", "game"):
        print("Usage: python3 scripts/run-live.py spike|game", file=sys.stderr)
        return 2
    mode = sys.argv[1]

    if not os.environ.get("OPENROUTER_API_KEY"):
        print("OPENROUTER_API_KEY is not set.", file=sys.stderr)
        print("Get a key at https://openrouter.ai/settings/keys, then run:", file=sys.stderr)
        print("  OPENROUTER_API_KEY=sk-or-... python3 scripts/run-live.py spike", file=sys.stderr)
        return 1

    proc = subprocess.run(
        ["npx", "vite-node", "scripts/live-run.ts", f"--mode={mode}"],
        cwd=ROOT, env=dict(os.environ),
    )
    return proc.returncode


if __name__ == "__main__":
    raise SystemExit(main())
