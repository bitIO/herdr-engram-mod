# herdr-engram

Read-only herdr mod that shows [engram](https://github.com/Gentleman-Programming/engram) memory activity live.

## CLI plugin (`cli/`)

A pane with a live feed of observation changes (saved, updated, deleted) for the active workspace's project, grouped by session.

Requires herdr >= 0.9, Node >= 24, `sqlite3` on `PATH` and engram 3.7.x. No build step, no dependencies.

### Install

```sh
herdr plugin link "$PWD/cli"
```

Bind a key to toggle the pane in `~/.config/herdr/config.toml`, then run `herdr server reload-config`:

```toml
[[keys.command]]
key = "prefix+e"
type = "plugin_action"
command = "herdr-engram.toggle"
description = "toggle engram feed"
```

Or run it once with `herdr plugin action invoke herdr-engram.toggle`. Remove with `herdr plugin unlink herdr-engram`.

### Usage

- `↑` `↓` (or `k` `j`) move through events; moving back to the top follows new ones again.
- `q` closes the pane.

The feed polls every 2 s and shows the 100 most recently changed observations, one entry each (read from engram's `observations` table; hard-deleted memories simply disappear). The database is `~/.engram/engram.db` (or `$ENGRAM_DATA_DIR/engram.db`), always opened with `sqlite3 -readonly`.

The project is the one engram recorded sessions for in the workspace directory (or its closest parent, else a subdirectory). A directory with no engram session yet shows a notice until the first one is recorded.

### Test

```sh
cd cli && node --test
```

## Specs

Proposal and approved mockups are in [`specs/`](specs/README.md).
