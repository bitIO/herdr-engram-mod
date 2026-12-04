// Plugin action: close this workspace's feed pane if it is open, otherwise open it.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const env = process.env;
const context = JSON.parse(env.HERDR_PLUGIN_CONTEXT_JSON || "{}");
const workspace: string = context.workspace_id || env.HERDR_WORKSPACE_ID || "";
const cwd: string = context.workspace_cwd || context.focused_pane_cwd || "";
const stateDir = env.HERDR_PLUGIN_STATE_DIR || tmpdir();
const stateFile = join(stateDir, `feed-pane-${workspace.replace(/[^\w-]/g, "_")}`);

const herdr = (...args: string[]) => spawnSync(env.HERDR_BIN_PATH || "herdr", args, { encoding: "utf8" });

let open: string | null = null;
try {
  open = readFileSync(stateFile, "utf8").trim();
} catch {}

// `plugin pane close` fails if the pane is already gone (closed with q), then we reopen.
if (open && herdr("plugin", "pane", "close", open).status === 0) {
  rmSync(stateFile, { force: true });
} else {
  const args = ["plugin", "pane", "open", "--plugin", env.HERDR_PLUGIN_ID || "herdr-engram", "--entrypoint", "feed",
    "--placement", "split", "--direction", "right", "--focus"];
  // A split targets a pane; herdr rejects --workspace for it.
  const target = context.focused_pane_id || env.HERDR_PANE_ID;
  if (target) args.push("--target-pane", target);
  if (cwd) args.push("--env", `ENGRAM_FEED_CWD=${cwd}`);
  const result = herdr(...args);
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout || String(result.error));
    process.exit(1);
  }
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(stateFile, JSON.parse(result.stdout).result.plugin_pane.pane.pane_id);
}
