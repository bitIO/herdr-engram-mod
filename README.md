# herdr-engram

Read-only herdr mod that shows [engram](https://github.com/Gentleman-Programming/engram) memory activity live.

## CLI plugin (`cli/`)

A sidebar token and a pane with a live feed of memory activity for the active workspace's project, grouped by session: observation changes (● saved, ◐ updated, ○ deleted), saved prompts (›) and sessions (▸ started, ▪ ended). Conflicts waiting for judgment are pinned above the feed (◆).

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

### Sidebar token

The plugin reports a `$engram` token on every workspace that has an engram project. Add a row for it
in `~/.config/herdr/config.toml` and run `herdr server reload-config`:

```toml
[ui.sidebar.spaces]
rows = [["state_icon", "workspace"], ["branch", "git_status"], ["$engram"]]
```

After linking the plugin, focus another workspace (or restart the herdr server) to start it.

| State | Token |
| --- | --- |
| calm | `engram ● 9 saved/1h  ▸ 2 live  sync ok` |
| pending conflict (newest titles) | `engram ◆ 1 conflict: “Watch the WAL file, don't poll” vs “Poll engram.db every…”` |
| sync degraded | `engram sync degraded: 14 behind  ● 9 saved/1h  ▸ 2 live` |
| sync failing | `engram sync failing: 12 waiting  ● 9 saved/1h  ▸ 2 live` |

Saves and conflicts are the workspace project's (the one of its first pane in an engram project); sync
is engram's cloud sync, omitted if there is none. A live session has not ended and had activity in the
last 30 minutes. The token is plain text (80 characters at most) and the sidebar truncates it to its width.

One background process per herdr server, run as the plugin's startup or `workspace.focused` hook, polls
every 10 s, also while the pane is closed. It exits with the server, or within about a minute of the
plugin being disabled or unlinked; tokens expire 30 s after it stops.

### Usage

- `↑` `↓` (or `k` `j`) move through events; moving back to the top follows new ones again.
- `enter` opens the selected event: the full memory (or prompt, or session summary) with its metadata and,
  for revised memories, the first line the latest revision added or removed. In the detail, `↑` `↓` scroll,
  `[` `]` go to the previous / next event and `esc` goes back. Pending conflicts stay pinned on top.
- `a` switches between the workspace's project and all projects. All projects is a one-line log, newest
  first, with a project column; pending conflicts appear as ◆ lines, and `enter` on one opens the newer memory.
- `q` closes the pane.

The pane opens on the workspace's project. The feed polls every 2 s and shows the 100 most recent events (read from engram's `observations`, `user_prompts` and `sessions` tables; one entry per observation, and hard-deleted records simply disappear). The conflict card shows the newest pending relation in `memory_relations` and how many are waiting; judge them in your agent. In panes under 18 rows (or 30 columns) it shrinks to one line. The database is `~/.engram/engram.db` (or `$ENGRAM_DATA_DIR/engram.db`), always opened with `sqlite3 -readonly`.

The project is the one engram recorded sessions for in the workspace directory (or its closest parent, else a subdirectory). A directory with no engram session yet shows a notice until the first one is recorded; `a` still shows all projects.

### Test

```sh
cd cli && node --test
```

## herdr-app mod (`app/`)

A sidebar block with the live feed of the last 24 hours: saved, updated and deleted memories, prompts,
sessions and conflicts waiting for judgment, grouped by session, plus sync health.

Requires herdr-app, engram 3.7.x (`~/.engram/engram.db`) and `sqlite3` on the `PATH`.

Install from the repo root (copy, because herdr-app writes its own type files into mod folders):

```sh
herdr-app check "$PWD/app"
mkdir -p ~/.config/herdr-app/mods/engram
cp -R app/. ~/.config/herdr-app/mods/engram/
```

The folder must be named `engram`. herdr-app docks the block on the right of the shown layout the first
time it sees it. Run the `cp` again to update; delete the folder to uninstall.

- The feed follows the active space's folder. **Project / All** in the block switches scope, as does
  the palette entry "engram: toggle project / all projects". To bind a key, add
  `"cmd-alt-e": "engram.toggle"` (or any free key) under `"global"` in `~/.config/herdr-app/keys.json`.
- Click a card (or the pinned conflict) to read the full memory behind it, with its metadata; sync and
  conflict status stay on top. **‹ Feed** goes back.
- A toast appears once for each new pending conflict (any project; click it to open the block) and when
  cloud sync turns degraded, failing or recovers. The Dock icon badge (macOS) counts pending conflicts,
  plus 1 while sync is failing. This checks every 10 seconds, also while the window is hidden, as long as
  the block is in the layout. Conflicts already pending on first run only count in the badge. herdr-app's
  own toast shows just the first line of the text.
- `×` hides the block. Bring it back with `herdr-app do layout.show '{"id":"<block id>"}'` (the id is in
  the layout file), or use the palette entry "engram: open the feed in a dialog".
- It polls every 3 seconds, and not while the window is hidden. The database is only opened with
  `sqlite3 -readonly`.

### Test

```sh
node --test test/*.test.js
```

## Specs

Proposal and approved mockups are in [`specs/`](specs/README.md).
