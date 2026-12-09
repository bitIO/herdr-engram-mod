// Which herdr terminal/agent produced an engram session. Read-only: `hc ls/get` and Claude Code's session files.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const DAY = 24 * 3600_000;

export type Agent = { label: string; agent: string }; // label: terminal name, else its `where`

export type Agents = { refresh(now?: number): Promise<void>; byId: Map<string, Agent> };

type Listed = { address: string; agent?: string; name?: string; where?: string };

export function createAgents(
  { hc = process.env.HERDR_ENGRAM_HC || "hc", sessionsDir = join(homedir(), ".claude", "sessions") } = {},
): Agents {
  const byId = new Map<string, Agent & { seen: number }>(); // remembered: a session that ended or was /clear-ed keeps its last terminal
  const pids = new Map<string, number>(); // `hc get` cache per terminal
  let signature = "";

  const hcJson = async (...args: string[]) => JSON.parse((await run(hc, args, { timeout: 5000 })).stdout);

  async function sessionIdOf(pid: number): Promise<string | null> {
    try {
      const id = JSON.parse(await readFile(join(sessionsDir, `${pid}.json`), "utf8")).sessionId;
      return typeof id === "string" && id ? id : null;
    } catch {
      return null;
    }
  }

  async function refresh(now = Date.now()) {
    let terminals: Listed[];
    try {
      terminals = (await hcJson("ls", "--json")).terminals ?? [];
    } catch {
      return; // no hc (or it failed): keep what is known
    }
    const live = terminals.filter((t) => t.agent === "claude-code");
    const next = live.map((t) => `${t.address}|${t.name ?? ""}|${t.where ?? ""}`).join("\n");
    if (next !== signature) pids.clear(); // terminal list changed: ask again
    signature = next;
    for (const t of live) {
      let pid = pids.get(t.address);
      if (pid === undefined) {
        try {
          pid = (await hcJson("get", t.address, "--json")).foreground?.pid;
        } catch {}
        if (typeof pid !== "number") continue;
        pids.set(t.address, pid);
      }
      const id = await sessionIdOf(pid); // re-read every tick: /clear changes it
      if (id) byId.set(id, { label: t.name || t.where || t.address, agent: "claude-code", seen: now });
    }
    for (const [id, a] of byId) if (now - (a as { seen: number }).seen > DAY) byId.delete(id);
  }

  return { refresh, byId };
}
