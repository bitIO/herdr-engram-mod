# AGENTS.md

- Stack: herdr TUI plugin in `cli/` (TypeScript on Node >=24, no build, `sqlite3 -readonly`); herdr-app mod in `app/mods/engram/` (gpui-kit JS; `app/` is the shareable folder with `RECIPE.md`, `preview.png`, `keys.json`); proposal and mockups in `specs/`.
- engram reads use `sqlite3 -readonly` only; never write to `~/.engram/engram.db` directly. Writes (pin/unpin, conflict judgments, #1) go only through engram's HTTP API, and tests run them against an isolated `engram serve` on a temp `ENGRAM_DATA_DIR`, never the real store.
- Work is tracked in GitHub issues (epic #12); one branch and PR per story into `main`.
