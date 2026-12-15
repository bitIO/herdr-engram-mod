# engram

A herdr-app mod that shows what your agents remember, live: a side panel with the last 24 hours of [engram](https://github.com/Gentleman-Programming/engram) memory activity for the project of the pane you are working in, grouped by session. A tab-bar button shows or hides it, toasts and the Dock badge flag conflicts and sync trouble, and you can pin a memory or resolve a conflict from it.

![engram](preview.png)

**Install name:** the folder must end up as `~/.config/herdr-app/mods/engram`. The mod loads its icon from `mods/engram/engram.svg` and the layout nodes and toasts refer to the mod as `engram`. This folder is laid out like the herdr-app home: copy `mods/engram/` as is into `~/.config/herdr-app/mods/`, and merge `keys.json` into the person's. A folder with another name breaks the icon and the layout nodes.

## What you see

Two blocks, both the same mod (`props.role` picks which):

- **Toggle button** in the tab bar row, after the tabs: 96px wide, the full row height, a 26px-high rounded button (radius 6) with the 16px `engram.svg` in `#5fb0ae` and the word "engram" at 12px. It is highlighted (`selected` background, `foreground` text) while the panel is shown, otherwise `chrome` background and `muted` text.
- **Panel**, a 380px column (min 320, max 720) at the right end of the row that holds the panes, background `chrome`, text 13px. Top to bottom:
  1. **Header**: the 16px icon, "engram" (14px semibold), a chip with the project name (12px, `raised` background, 1px `border`, radius 6; "all projects" when scoped to all), then the version `v0.2.0` (12px, muted) and a `×`.
  2. **Tabs row** (bottom border): "Feed" (semibold), a `× <type>` chip in `accent` while a type filter is on, and at the right a two-segment **Project | All** control (the active one on `raised`).
  3. A **conflict card** when conflicts wait for judgment: `#ec7b5d` border at 40% and background at 8%, radius 8: "◆ N conflicts waiting for judgment", the newest conflict's titles (`new` / `old`), its relation (`#ec7b5d`), confidence (2 decimals) and topic.
  4. A **counts row** (rounded 8, 1px border): five equal cells, Saved, Updated, Prompts, Sessions, Conflicts, each a 15px number over an 11.5px label. Conflicts turn `#ec7b5d` when above 0; the selected type is `accent`.
  5. The **feed**, scrollable: day groups (uppercase 11px muted label, e.g. TODAY), and in each a **session header** (7px dot: filled `#6f9ee0` if live, hollow if ended; session name semibold; the herdr terminal that runs it in `#6f9ee0`, e.g. `Mis cosas / 3 · claude-code`; a muted summary; "live" in `#82b48c`; the project name when scoped to All) above its **cards** on a 1px left rule. A card is a `raised` rounded-7 row with an 8px dot (observation `#5fb0ae`, prompt `#ab8ad8`, session `#6f9ee0` square, conflict `#ec7b5d`; "Updated" is a ring), a colored 12px label (Saved, Updated, Deleted, Prompt, Session started/ended, Conflict), the title (semibold for memories), the age at the right, a muted meta line and a one-line snippet, and a `›`. At most 3 cards per session ("N more in this session"), 30 sessions ("N more sessions today").
  6. **Footer**: "Sync ok / degraded / failing" (`#82b48c` / `#d9ae5f` / `#e0625b`) on the left, a short note on the right.
- **Detail view** (replaces the tabs and feed): sync and conflict status on top, then the dot and title (16px semibold), rows (Event with its age, Type, Project, Scope, Topic, Agent...), **Pin**/**Unpin** and, for a pending conflict, **Resolve…** buttons, the memory rendered as markdown (selectable), for a conflict the other memory under its own heading, and for a revised memory the first line the latest revision added (`#82b48c`) or removed. A bottom bar has **‹ Feed** and the reference.

## How it behaves

- Scope follows the focused pane's folder (else the active space's); the project is the engram project recorded for that folder or its closest parent. **Project | All** and the palette entry switch scope. When focusing a pane moves the panel to another project, the project chip pulses (opacity 1 to 0.35, about 0.9 s) once; not on first load, polls or scope switches.
- Clicking a count filters the feed to that type (Conflicts also lists the pending ones; Sessions lists every session with start and end); click it again or the `× type` chip to clear. The filter survives polls and scope switches; deleted memories show only unfiltered.
- Clicking a card or the conflict card opens its detail. **Pin/Unpin** acts at once. **Resolve…** shows six relations (`supersedes`, `conflicts_with`, `related`, `compatible`, `scoped`, `not_conflict`) with a one-line meaning each; picking one asks "Mark this conflict as X?" with **Confirm X** and **Cancel**. The conflict leaves the pending list on the next read. If engram's API cannot be reached the detail says so in `#ec7b5d` and nothing changes.
- The panel polls every 3 s, and not while the window is hidden or the panel is hidden. Every 10 s, always (also hidden), the mod checks conflicts and sync: one toast per new pending conflict (error level, clicking shows the panel), a toast when sync turns degraded, failing (stays until recovery) or recovers; Dock badge = pending conflicts + 1 while sync fails. Conflicts already pending on first run only count in the badge.
- `×`, the button, `cmd-alt-e` and the palette entry "engram: show / hide the panel" toggle the panel (`layout.toggle` on `engram-panel`). "engram: toggle project / all projects" is the command `engram.toggle` (bindable, e.g. `cmd-alt-shift-e`). "engram: open the feed in a dialog" opens the panel as a dialog without layout nodes.
- The gear on a degraded sync footer opens the blocked-projects list. Each row has two icon buttons with a hover tooltip and an accessibility label: ignore / stop ignoring (as before) and **view the memories**. The view lists that project's live observations in sections by type (read with `sqlite3 -readonly`), a type chip row on top (click to filter, click again to clear) and **‹ Projects** to go back. Each memory has **edit** (title and content in a form, **Save** / **Cancel**) and **delete** (asks "Delete this memory? This can't be undone." with **Delete** / **Cancel**; cancelling changes nothing). Edits do not reach the cloud (the project is not enrolled); deletes cannot be undone. Without engram's API both say so and change nothing. Only observations, only from this list.
- Session headers name the herdr terminal of Claude Code sessions: `hc ls --json`, `hc get <address> --json` (foreground pid) and `~/.claude/sessions/<pid>.json` (`sessionId`); remembered 24 h.

## Built from

Files (all in `mods/engram/`): `mod.json`, `main.js` (the `View`, both roles), `feed.js` (SQL and view model), `watch.js` (toast and badge diff), `actions.js` (writes), `agents.js` (terminal attribution), `ignore.js` (shared ignored-projects file), `engram.svg` (16px icon), `settings.svg` (gear on the actionable sync footer), `eye.svg`, `eye-off.svg`, `file-text.svg`, `pencil.svg`, `trash.svg` (icon buttons of the blocked list and the memories view), `keys.json`, `jsconfig.json`. Imports: `gpui-kit`, `gpui-base` (`v_flex`, `h_flex`, `TextView.markdown`) and `herdr` (`spaces`, `focused`, `exec`, `home`, `theme`, `run`, `window`, `layout`, `props`, `closeOverlay`, `nextCommand`, `checking`, `shared`, `setShared`, `notify`, `setBadge`, `readTextFile`). Colors from `theme()` except the fixed ones above.

`mod.json`: `{"place":"none","title":"engram","palette":[...]}` with three palette entries: `layout.toggle {id:"engram-panel"}`, `engram.toggle`, `mod.open {name:"engram"}`, all group `engram`.

**Layout nodes it expects** (add to your layout; the mod does not dock itself):

- In `tabs-row`, after the tabs: `{ "id": "engram-toggle", "type": "block", "size": { "px": 96 }, "content": { "mod": "engram", "props": { "role": "toggle" } } }`
- Last child of `work-body`: `{ "id": "engram-panel", "type": "column", "size": { "px": 380 }, "min": 320, "max": 720, "hidden": true, "children": [ { "id": "engram", "type": "block", "content": { "mod": "engram" } } ] }`. Keep the id `engram-panel`.

**Key** (`keys.json`, section `global`): `"cmd-alt-e": "layout.toggle:engram-panel"`.

**Programs it runs** (through `exec`):

- `sqlite3 -readonly -batch ... ~/.engram/engram.db "<select>"` for every read (feed, detail, toasts). It never writes the database.
- `sh -c` with `curl` to engram's local HTTP API, `http://127.0.0.1:${ENGRAM_PORT:-7437}`: `PUT`/`DELETE /observations/<id>/pin`, `POST /conflicts/judge` (`{judgment_id, relation}`), `PATCH /observations/<id>?expected_project=<project>` (`{title, content}`) and `DELETE /observations/<id>?expected_project=<project>` (engram 3.7.2 requires `expected_project`; a soft delete), with `Authorization: Bearer $ENGRAM_HTTP_TOKEN` (via stdin, not argv) when set. These are the only writes.
- `hc ls --json` and `hc get <address> --json`, read-only, for terminal attribution.

**Files outside its folder it reads:** `~/.engram/engram.db` (via sqlite3) and `~/.claude/sessions/<pid>.json` (via `readTextFile`). No network beyond 127.0.0.1.

engram's schema (3.7.x) is read directly: `observations`, `observation_versions`, `user_prompts`, `sessions`, `memory_relations`, `sync_state`, `sync_mutations`. Timestamps are UTC without a zone and sometimes carry fractions.

## Watch out

- Requires `sqlite3`, `curl` (for pin/resolve) and, optionally, `hc` on the `PATH`; without `hc` the headers just have no terminal.
- engram has no push: polling only. Opening sqlite always uses `-readonly` and `.timeout 500` because the database is live (WAL).
- Counts cover the newest 2000 events of the last 24 h; 3 cards per session unfiltered, 20 filtered.
- herdr-app's own toast shows only the first line of the body.
- Shipped layouts cannot take new nodes: clone one first (`herdr-app do layout.clone '{"name":"main"}'`).
- The pulse cannot be disabled; herdr-app has no reduced-motion setting.
- If the schema changes the panel shows a clear message instead of the feed.

## Done when

- `herdr-app check` passes on `mods/engram`.
- With both layout nodes added, the tab bar shows an **engram** button; it, `cmd-alt-e` and `×` show and hide a 380px panel.
- The panel lists the last 24 hours of the focused folder's engram project grouped by session, with counts for Saved, Updated, Prompts, Sessions and Conflicts; **All** lists every project.
- Clicking a count filters the feed and clicking it again clears it; clicking a card opens its detail and **‹ Feed** returns.
- **Pin** on a memory marks it pinned through the API; with a pending conflict, **Resolve…** then **Confirm** removes it from the pending list. With `engram serve` stopped both say they cannot reach engram and change nothing.
- A new pending conflict raises a toast and the Dock badge; the database file is never opened for writing.
