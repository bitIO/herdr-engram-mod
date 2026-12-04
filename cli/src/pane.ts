// The feed pane process: poll engram, redraw, handle keys.
import { dbPath, readDetail, readFeed, type Detail, type Snapshot } from "./engram.ts";
import { displayOrder, maxScroll, render, type View } from "./render.ts";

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

const cwd = workspaceCwd(process.env);
const db = dbPath();
let snapshot: Snapshot | null = null;
let error: string | null = null;
let all = false; // scope: the workspace project, or all projects
let selected: string | null = null;
let opened: string | null = null; // event id shown in detail
let loaded: { id: string; detail: Detail | null } | null = null;
let scroll = 0;

const view = (): View => ({
  snapshot, error, selected, now: Date.now(),
  width: process.stdout.columns || 80, height: process.stdout.rows || 24,
  open: opened ? { detail: loaded?.id === opened ? loaded.detail : undefined, scroll } : null,
});

function draw() {
  const lines = render(view());
  process.stdout.write(`\x1b[H${lines.map((l) => `${l}\x1b[K`).join("\r\n")}\x1b[J`);
}

async function poll() {
  try {
    await read();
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
  const scope = all;
  const next = await readFeed(db, cwd, undefined, scope);
  if (scope === all) snapshot = next;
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
  draw();
  load().then(draw, (e) => {
    error = (e as Error).message;
    draw();
  });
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
  else if (!opened) {
    if (arrow) move(arrow);
    else if (key === "\r" || key === "\n") open();
    else if (key === "a") toggleScope();
  } else if (arrow) scrollBy(arrow);
  else if (key === "[") step(-1);
  else if (key === "]") step(1);
  else if (key === "\x1b") show(null);
});
process.stdin.on("end", quit);
process.stdout.on("resize", draw);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, quit);
draw();
poll();
