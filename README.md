# herdr-engram

A read-only view of [engram](https://github.com/Gentleman-Programming/engram) agent-memory activity inside herdr.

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
- `×` hides the block. Bring it back with `herdr-app do layout.show '{"id":"<block id>"}'` (the id is in
  the layout file), or use the palette entry "engram: open the feed in a dialog".
- It polls every 3 seconds, and not while the window is hidden. The database is only opened with
  `sqlite3 -readonly`.

## Development

```sh
node --test
```

Mockups: [`specs/`](specs/README.md).
