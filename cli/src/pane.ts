// The feed pane process: poll engram, redraw, handle keys.
import { dbPath, readFeed, type Snapshot } from "./engram.ts";
import { displayOrder, render } from "./render.ts";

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
let selected: number | null = null;

function draw() {
  const lines = render({
    snapshot, error, selected, now: Date.now(),
    width: process.stdout.columns || 80, height: process.stdout.rows || 24,
  });
  process.stdout.write(`\x1b[H${lines.map((l) => `${l}\x1b[K`).join("\r\n")}\x1b[J`);
}

async function poll() {
  try {
    snapshot = await readFeed(db, cwd);
    error = null;
  } catch (e) {
    error = (e as Error).message; // the last good snapshot stays on screen
  }
  draw();
  setTimeout(poll, POLL_MS);
}

function move(step: number) {
  if (!snapshot?.project) return;
  const order = displayOrder(snapshot.events);
  const index = Math.max(0, order.indexOf(selected ?? snapshot.events[0]?.seq));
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
  if (key === "q" || key === "\x03") quit();
  else if (key === "\x1b[A" || key === "\x1bOA" || key === "k") move(-1);
  else if (key === "\x1b[B" || key === "\x1bOB" || key === "j") move(1);
});
process.stdin.on("end", quit);
process.stdout.on("resize", draw);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, quit);
draw();
poll();
