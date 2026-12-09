# herdr-engram

herdr mod that shows [engram](https://github.com/Gentleman-Programming/engram) memory activity live. It reads engram's database read-only; pin and resolve actions (CLI and app) write only through engram's HTTP API.

![engram in herdr: CLI pane, app panel, filter by type and conflict resolution](docs/screenshots/composite.png)

## CLI plugin (`cli/`)

A sidebar token and a pane with a live feed of memory activity for the active workspace's project, grouped by session: observation changes (● saved, ◐ updated, ○ deleted), saved prompts (›) and sessions (▸ started, ▪ ended). Conflicts waiting for judgment are pinned above the feed (◆).

<img src="docs/screenshots/cli-pane.png" alt="engram feed pane in the herdr CLI" width="520">

Requires herdr >= 0.9, Node >= 24, `sqlite3` on `PATH` and engram 3.7.x. No build step, no dependencies.

### Install

From the herdr marketplace (listed at [herdr.dev/plugins](https://herdr.dev/plugins/) as **Engram**), or straight from GitHub:

```sh
herdr plugin install bitIO/herdr-engram-mod/cli
herdr plugin update   # later, to pick up new releases
```

Pin a release with `--ref v0.1.1`. The herdr-app mod below is shared separately, at herdr.dev/mods.

From a local clone (development):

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

<img src="docs/screenshots/cli-token.png" alt="$engram token in the herdr sidebar" width="240">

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

Saves and conflicts are the workspace project's (the one of its focused pane if that is in an engram project, else of its first pane in one); sync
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
- In the detail, `p` pins or unpins the memory (★ marks pinned ones in the feed and detail). `r` appears when the memory is part of a pending conflict: pick a relation (`supersedes`, `conflicts_with`, `related`, `compatible`, `scoped`, `not_conflict`) with `↑` `↓` and `enter`, then confirm with `y` (`esc` cancels).
- `q` closes the pane.

Pin and resolve are the only writes, and they go through engram's HTTP API (`127.0.0.1:$ENGRAM_PORT`, default 7437; `Authorization: Bearer $ENGRAM_HTTP_TOKEN` when set), never the database file. If the API is unreachable (`engram serve` not running) the pane says so and changes nothing; reads stay `sqlite3 -readonly`.

Each session header (and the detail) names the herdr terminal that produced it, e.g. `session 4f2a  Mis cosas / 3 · claude-code`: the terminal's name if set, else its `where`. Only live `claude-code` terminals are mapped, by `hc ls --json`, `hc get` (cached per terminal, asked again when the terminal list changes) and `sessionId` in `~/.claude/sessions/<pid>.json`; a mapping is remembered for 24 h, so a session that ended or was `/clear`-ed keeps its last terminal. Other agents, and sessions seen before the pane started, show no agent. Needs `hc` on the `PATH` (override with `HERDR_ENGRAM_HC`); without it the header is unchanged. Only `hc ls` and `hc get` run.

The pane follows the focused pane's folder (else the workspace's), so a workspace holding panes of several projects shows the one you are working in; focusing the feed pane itself keeps the last folder. The feed polls every 2 s and shows the 100 most recent events (read from engram's `observations`, `user_prompts` and `sessions` tables; one entry per observation, and hard-deleted records simply disappear). The conflict card shows the newest pending relation in `memory_relations` and how many are waiting; judge them in your agent. In panes under 18 rows (or 30 columns) it shrinks to one line. The database is `~/.engram/engram.db` (or `$ENGRAM_DATA_DIR/engram.db`), always opened with `sqlite3 -readonly`.

The project is the one engram recorded sessions for in the workspace directory (or its closest parent, else a subdirectory). A directory with no engram session yet shows a notice until the first one is recorded; `a` still shows all projects.

### Test

```sh
cd cli && node --test
```

### Release

The marketplace lists public repos with the GitHub topic `herdr-plugin` whose default branch has a parseable `cli/herdr-plugin.toml`. To publish: add the topics once (`gh repo edit --add-topic herdr-plugin --add-topic herdr-mod`; `herdr-mod` lists the app mod, which needs `app/RECIPE.md` and `app/preview.png`); to release, bump `version` in `cli/herdr-plugin.toml` and `VERSION` in `app/mods/engram/main.js`, merge to `main`, then `git tag v<version> && git push origin v<version>` and create a GitHub release for it. The index refreshes every 30 minutes (current release: `v0.1.1`).

## herdr-app mod (`app/mods/engram/`)

A tab-bar button that shows or hides a panel with the live feed of the last 24 hours: saved, updated
and deleted memories, prompts, sessions and conflicts waiting for judgment, grouped by session, plus
sync health.

Requires herdr-app, engram 3.7.x (`~/.engram/engram.db`) and `sqlite3` on the `PATH`.

<img src="docs/screenshots/app-panel.png" alt="engram panel in herdr-app" width="300"> <img src="docs/screenshots/app-filter.png" alt="Feed filtered by conflicts" width="300">

### Agent attribution

A session header (and the event detail's Agent row) names the herdr terminal that runs that Claude Code session: the terminal's name if set, else its `where` (e.g. `Mis cosas / 3`), plus `claude-code`. It maps engram's session id through `hc ls` / `hc get` (read-only, `hc` on the `PATH`) and `~/.claude/sessions/<pid>.json`, on the feed's poll. A session that ended or was `/clear`-ed keeps its last known terminal for the day; other agents and unknown sessions keep the plain header.

### Pin and resolve

<img src="docs/screenshots/app-resolve.png" alt="Resolving a pending conflict" width="300">

Open an event: a memory has **Pin** / **Unpin** (no confirmation; pinned memories show `pinned` in the feed and a Pinned row in the detail). A pending conflict has **Resolve…**: pick a relation (`supersedes`, `conflicts_with`, `related`, `compatible`, `scoped`, `not_conflict`), then confirm; the conflict leaves the pending list on the next read. These are the only writes, and they go through engram's HTTP API (`127.0.0.1:7437`, or `ENGRAM_PORT`; `Authorization: Bearer $ENGRAM_HTTP_TOKEN` when set) using `curl`, which must be on the `PATH`. If the API is unreachable the panel says so and nothing changes.

From herdr.dev/mods: ask your herdr-app agent to add `herdr.dev/mods/bitIO/herdr-engram-mod` (or this repo's `app` folder, laid out like the herdr-app home; its [`RECIPE.md`](app/RECIPE.md) describes the mod). It installs as `~/.config/herdr-app/mods/engram`. The layout nodes and key below are still needed.

Install from the repo root (copy, because herdr-app writes its own type files into mod folders):

```sh
herdr-app check "$PWD/app/mods/engram"
mkdir -p ~/.config/herdr-app/mods/engram
cp -R app/mods/engram/. ~/.config/herdr-app/mods/engram/
```

The folder must be named `engram`. The mod doesn't dock itself: add two nodes to your layout
(`~/.config/herdr-app/layouts/<name>.json`; shipped layouts can't take new nodes, so run
`herdr-app do layout.clone '{"name":"main"}'` first if you are on one).

The button, as a child of the tab bar row (`tabs-row`), after the tabs:

```json
{ "id": "engram-toggle", "type": "block", "size": { "px": 96 },
  "content": { "mod": "engram", "props": { "role": "toggle" } } }
```

The panel, as the last child of the row that holds the panes (`work-body`):

```json
{ "id": "engram-panel", "type": "column", "size": { "px": 380 }, "min": 320, "max": 720, "hidden": true,
  "children": [ { "id": "engram", "type": "block", "content": { "mod": "engram" } } ] }
```

Keep the id `engram-panel`: the button, the key, `×` and the toasts use it. For the show / hide key,
add the line from [`app/keys.json`](app/keys.json) under `"global"` in `~/.config/herdr-app/keys.json`:

```json
"cmd-alt-e": "layout.toggle:engram-panel"
```

Run the `cp` again to update. If an earlier version docked an `engram` block on its own, delete that
node (the block whose `content.mod` is `engram`) from the layout before adding these.

To uninstall, remove both nodes from the layout and the line from `keys.json`, then delete
`~/.config/herdr-app/mods/engram/`.

- The **engram** button in the tab bar, `cmd-alt-e` and the palette entry "engram: show / hide the
  panel" show or hide the panel; its `×` hides it.
- The feed follows the focused pane's folder (else the active space's). **Project / All** in the block switches scope, as does
  the palette entry "engram: toggle project / all projects". To bind a key, add
  `"cmd-alt-shift-e": "engram.toggle"` (or any free key) under `"global"` in `keys.json`; it reaches
  the panel only while it is shown.
- When focusing a pane switches the panel to another project, the project chip in the header pulses for
  under a second. It doesn't pulse on first load, on polls of the same project, or when switching
  **Project / All**. herdr-app doesn't expose a reduced-motion setting, so the pulse can't be turned off.
- Click a type in the counts row (**Saved**, **Updated**, **Prompts**, **Sessions**, **Conflicts**) to list
  only that kind; the type is highlighted. Click it again, or the **× type** chip next to **Feed**, to clear.
  The filter stays across **Project / All** and polls. The pinned conflict hides while another type is
  selected; **Conflicts** also lists the pending ones behind it, and **Sessions** every session with its
  start and end. A filtered session shows up to 20 cards; deleted memories show only unfiltered.
- Click a card (or the pinned conflict) to read the full memory behind it, with its metadata; sync and
  conflict status stay on top. **‹ Feed** goes back.
- A toast appears once for each new pending conflict (any project; click it to open the panel) and when
  cloud sync turns degraded, failing or recovers. The Dock icon badge (macOS) counts pending conflicts,
  plus 1 while sync is failing. This checks every 10 seconds, also while the window is hidden, as long as
  the button or the panel is in the layout. Conflicts already pending on first run only count in the
  badge. herdr-app's own toast shows just the first line of the text.
- The palette entry "engram: open the feed in a dialog" works without the layout nodes.
- It polls every 3 seconds, and not while the window is hidden. The database is only opened with
  `sqlite3 -readonly`.

### Test

```sh
node --test
```

## Specs

Proposal and approved mockups are in [`specs/`](specs/README.md).
