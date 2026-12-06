// Keeps the $engram sidebar token of every workspace fresh while the herdr server runs.
// Runs in the foreground of the startup or event hook that launched it; only one instance polls.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { dbPath, readStatus } from "./engram.ts";
import { token } from "./render.ts";

const env = process.env;
const POLL_MS = Number(env.ENGRAM_TOKEN_POLL_MS) || 10_000; // gentle: three herdr/sqlite reads and one report per workspace
const TTL_MS = Math.max(5000, POLL_MS * 3); // the token disappears by itself if this process dies
const STALE_MS = Math.max(2000, POLL_MS * 3);
const plugin = env.HERDR_PLUGIN_ID || "herdr-engram";
const root = resolve(import.meta.dirname, "..");
const stateDir = env.HERDR_PLUGIN_STATE_DIR || tmpdir();
const lock = join(stateDir, `token-${(env.HERDR_SOCKET_PATH || "default").replace(/[^\w-]/g, "_").slice(-100)}.pid`);
const me = String(process.pid);

function herdr(...args: string[]) {
  const { status, stdout } = spawnSync(env.HERDR_BIN_PATH || "herdr", args, { encoding: "utf8", timeout: 5000 });
  return status === 0 ? stdout : null;
}

const owner = () => {
  try {
    return readFileSync(lock, "utf8");
  } catch {
    return null;
  }
};
const release = () => owner() === me && rmSync(lock, { force: true });

// A lock nobody has touched lately belongs to a dead poller.
try {
  if (Date.now() - statSync(lock).mtimeMs < STALE_MS) process.exit(0);
} catch {}
mkdirSync(stateDir, { recursive: true });
writeFileSync(lock, me);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => {
    release();
    process.exit(0);
  });

type Pane = { workspace_id: string; cwd?: string | null; focused?: boolean };

let failures = 0;
let complaint = "";
// Two pollers started at once: whoever wrote the lock last stays.
for (let tick = 0; owner() === me; tick++) {
  utimesSync(lock, new Date(), new Date());
  try {
    // Disabling or unlinking the plugin doesn't stop its processes, so check about once a minute.
    if (tick % 6 === 0) {
      const listed = herdr("plugin", "list", "--plugin", plugin, "--json");
      if (listed && !JSON.parse(listed).result.plugins.some((p: { enabled: boolean }) => p.enabled)) break;
    }
    const listed = herdr("pane", "list");
    if (listed === null) {
      if (++failures >= 3) break; // the server is gone
    } else {
      failures = 0;
      // A workspace's directory is that of its focused pane if that is in an engram project, else of its first pane that is.
      // The feed pane runs in the plugin folder.
      const panes: Pane[] = JSON.parse(listed).result.panes.filter((p: Pane) => p.cwd && p.cwd !== root)
        .sort((a: Pane, b: Pane) => Number(!!b.focused) - Number(!!a.focused)); // stable
      const { activity, sync } = await readStatus(dbPath(), panes.map((p) => p.cwd!));
      const done = new Set<string>(); // workspaces without a project get no report; an old token expires
      panes.forEach((p, i) => {
        const found = activity[i];
        if (!found || done.has(p.workspace_id)) return;
        done.add(p.workspace_id);
        herdr("workspace", "report-metadata", p.workspace_id, "--source", plugin,
          "--token", `engram=${token(found, sync)}`, "--ttl-ms", String(TTL_MS));
      });
      complaint = "";
    }
  } catch (error) {
    const message = (error as Error).message;
    if (message !== complaint) process.stderr.write(`${(complaint = message)}\n`);
  }
  await sleep(POLL_MS);
}
release();
