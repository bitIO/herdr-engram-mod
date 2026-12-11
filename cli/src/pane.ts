// The feed pane process: poll engram, redraw, handle keys.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { dbPath, pickCwd, readDetail, readFeed, readSync, toggleIgnored, type Detail, type Snapshot, type Sync } from "./engram.ts";
import { createAgents } from "./agents.ts";
import { judge, RELATIONS, setPin } from "./api.ts";
import { displayOrder, maxScroll, render, type Action, type View } from "./render.ts";

const POLL_MS = 2000; // gentle: engram has no push

function workspaceCwd(env: NodeJS.ProcessEnv): string {
  if (env.ENGRAM_FEED_CWD) return env.ENGRAM_FEED_CWD;
  try {
    const context = JSON.parse(env.HERDR_PLUGIN_CONTEXT_JSON ?? "{}");
    return context.workspace_cwd || context.focused_pane_cwd || process.cwd();
  } catch {
    return process.cwd();
  }
}

const workspaceFolder = workspaceCwd(process.env);
const root = resolve(import.meta.dirname, ".."); // the feed pane itself runs here
// last folder of a focused pane that isn't this one; the one focused when the pane was opened to begin with
const context = (() => {
  try {
    return JSON.parse(process.env.HERDR_PLUGIN_CONTEXT_JSON ?? "{}");
  } catch {
    return {};
  }
})();
let focusedFolder: string = context.focused_pane_cwd || "";
let cwd = workspaceFolder;

// Follow the focused pane's folder, falling back to the workspace's when that is in no project.
// herdr is asked for the workspace's panes; a failure keeps the last folder.
async function follow() {
  const workspace = process.env.HERDR_WORKSPACE_ID || context.workspace_id; // shortcut: assumes one of the two is set, else the workspace folder is used
  if (workspace) {
    const listed = spawnSync(process.env.HERDR_BIN_PATH || "herdr", ["pane", "list", "--workspace", workspace], { encoding: "utf8", timeout: 5000 });
    try {
      const panes: { cwd?: string | null; focused?: boolean }[] = JSON.parse(listed.stdout).result.panes;
      focusedFolder = panes.find((p) => p.focused && p.cwd && p.cwd !== root)?.cwd ?? focusedFolder;
    } catch {}
  }
  cwd = await pickCwd(db, [focusedFolder, workspaceFolder].filter(Boolean));
}
const db = dbPath();
const agents = createAgents();
let snapshot: Snapshot | null = null;
let error: string | null = null;
let all = false; // scope: the workspace project, or all projects
let selected: string | null = null;
let opened: string | null = null; // event id shown in detail
let loaded: { id: string; detail: Detail | null } | null = null;
let scroll = 0;
let action: Action | undefined; // resolving the open conflict
let sync: Sync = null;
let manage: { index: number } | null = null; // the blocked-projects screen
let notice: View["notice"] = null;

const view = (): View => ({
  snapshot, error, selected, now: Date.now(),
  width: process.stdout.columns || 80, height: process.stdout.rows || 24,
  notice, agents: agents.byId, sync, manage,
  open: opened ? { detail: loaded?.id === opened ? loaded.detail : undefined, scroll, action } : null,
});

function draw() {
  const lines = render(view());
  process.stdout.write(`\x1b[H${lines.map((l) => `${l}\x1b[K`).join("\r\n")}\x1b[J`);
}

async function poll() {
  try {
    await follow();
    await agents.refresh(); // never throws: a failing hc keeps the last mapping
    await read();
    sync = await readSync(db).catch(() => sync);
    await load();
    error = null;
  } catch (e) {
    error = (e as Error).message; // the last good snapshot stays on screen
  }
  draw();
  setTimeout(poll, POLL_MS);
}

// A read that finishes after the scope changed again is dropped.
async function read() {
  const [scope, folder] = [all, cwd];
  const next = await readFeed(db, folder, undefined, scope);
  if (scope === all) snapshot = next;
}

// s: the projects blocking the sync; enter ignores or restores one, in the list the app reads too.
function blockedKey(key: string, arrow: number) {
  const list = sync?.blocked ?? [];
  if (key === "\x1b") manage = null;
  else if (arrow) manage = { index: Math.max(0, Math.min(list.length - 1, manage!.index + arrow)) };
  else if ((key === "\r" || key === "\n") && list[manage!.index]) {
    try {
      toggleIgnored(list[manage!.index].name);
    } catch (e) {
      notice = { text: (e as Error).message, error: true };
    }
    readSync(db).then((next) => { sync = next; draw(); }, () => {});
    return;
  }
  draw();
}

function toggleScope() {
  all = !all;
  selected = null;
  read().then(draw, (e) => {
    error = (e as Error).message;
    draw();
  });
}

// The open record is re-read on every poll, so new revisions show up while reading.
async function load() {
  const id = opened;
  if (!id) return;
  const detail = await readDetail(db, id);
  if (id === opened) loaded = { id, detail }; // a slower read of a previous event is dropped
}

function show(id: string | null) {
  opened = id;
  scroll = 0;
  action = undefined;
  notice = null;
  draw();
  load().then(draw, (e) => {
    error = (e as Error).message;
    draw();
  });
}

// pin/unpin and judgments: the API call, then a fresh read so the screen shows engram's new state.
async function write(what: string, call: () => Promise<void>) {
  try {
    await call();
    notice = { text: what, error: false };
  } catch (e) {
    notice = { text: (e as Error).message, error: true };
  }
  action = undefined;
  draw();
  await Promise.all([read(), load()]).catch((e) => (error = (e as Error).message));
  draw();
}

function pin() {
  const d = loaded?.id === opened ? loaded.detail : null;
  if (d && (d.id[0] === "o" || d.id[0] === "c")) write(d.pinned ? "Unpinned." : "Pinned.", () => setPin(d.recordId, !d.pinned));
}

// r: pick a relation, confirm, then judge.
function resolveKey(key: string, arrow: number) {
  const d = loaded?.id === opened ? loaded.detail : null;
  if (!action) {
    if (d?.judgment) action = { step: "pick", index: 0 };
  } else if (action.step === "pick") {
    if (arrow) action = { step: "pick", index: Math.max(0, Math.min(RELATIONS.length - 1, action.index + arrow)) };
    else if (key === "\r" || key === "\n") action = { step: "confirm", relation: RELATIONS[action.index][0] };
    else if (key === "\x1b") action = undefined;
  } else if (key === "y" && d?.judgment) {
    const [relation, id] = [action.relation, d.judgment];
    write(`Conflict resolved as ${relation}.`, () => judge(id, relation));
    return;
  } else if (key === "\x1b" || key === "n") action = undefined;
  draw();
}

function open() {
  if (!snapshot?.project) return;
  const id = selected ?? snapshot.events[0]?.id;
  if (id) show(id);
}

// [ ] in the detail: the neighbouring feed event, which also becomes the feed selection.
function step(by: number) {
  const before = selected;
  selected ??= opened;
  move(by);
  const next = selected ?? (snapshot?.project ? snapshot.events[0]?.id : undefined);
  if (next && next !== opened) show(next);
  else selected = before;
}

function scrollBy(by: number) {
  scroll = Math.max(0, Math.min(maxScroll(view()), scroll + by));
  draw();
}

function move(step: number) {
  if (!snapshot?.project) return;
  const order = displayOrder(snapshot.events, !!snapshot.all);
  const index = Math.max(0, order.indexOf(selected ?? snapshot.events[0]?.id));
  const next = Math.min(order.length - 1, Math.max(0, index + step));
  selected = next <= 0 ? null : order[next];
  draw();
}

function quit() {
  process.stdout.write("\x1b[?25h\x1b[?1049l");
  process.exit(0);
}

process.stdout.write("\x1b[?1049h\x1b[?25l");
process.stdin.setRawMode?.(true);
process.stdin.on("data", (data) => {
  const key = data.toString();
  const arrow = key === "\x1b[A" || key === "\x1bOA" || key === "k" ? -1 : key === "\x1b[B" || key === "\x1bOB" || key === "j" ? 1 : 0;
  if (key === "q" || key === "\x03") quit();
  else if (manage) blockedKey(key, arrow);
  else if (!opened) {
    if (arrow) move(arrow);
    else if (key === "\r" || key === "\n") open();
    else if (key === "a") toggleScope();
    else if (key === "s" && sync?.blocked.length) manage = { index: 0 }, draw();
  } else if (action || key === "r") resolveKey(key, arrow);
  else if (key === "p") pin();
  else if (arrow) scrollBy(arrow);
  else if (key === "[") step(-1);
  else if (key === "]") step(1);
  else if (key === "\x1b") show(null);
});
process.stdin.on("end", quit);
process.stdout.on("resize", draw);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, quit);
draw();
poll();
