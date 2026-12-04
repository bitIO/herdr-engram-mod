# AGENTS.md

- Stack: herdr TUI plugin in `cli/` (TypeScript on Node >=24, no build, `sqlite3 -readonly`); herdr-app mod in `app/` (gpui-kit JS); proposal and mockups in `specs/`.
- engram data is read-only: never write to `~/.engram/engram.db` or call mutating engram endpoints.
- Work is tracked in GitHub issues (epic #12); one branch and PR per story into `main`.
