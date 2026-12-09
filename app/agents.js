// Which herdr terminal runs which Claude Code session. Read-only: `hc ls` / `hc get` and ~/.claude/sessions/<pid>.json. No herdr imports, so node can test it.

const DAY = 86_400_000;
const json = async (exec, args) => {
  const r = await exec("hc", args, { timeout: 5000 });
  if (r.code !== 0) throw new Error(r.stderr || `hc exited ${r.code}`);
  return JSON.parse(r.stdout);
};

/** Keeps sessionId -> { label, agent } for live claude-code terminals and remembers each for a day, so a session that ended or was /cleared keeps its last terminal.
 *  Never throws: without hc the feed just has no attribution. */
export function agentTracker(exec, readTextFile, home) {
  const known = new Map(); // sessionId -> { label, agent, seen }
  const pids = new Map(); // terminal address -> { signature, pid }: `hc get` runs only when the terminal list changed
  return {
    get: (session) => known.get(session) ?? null,
    /** What the screen shows, without the refresh times: changes only when a redraw is needed. */
    snapshot: () => JSON.stringify([...known].map(([id, { label, agent }]) => [id, label, agent])),
    async update(now) {
      let list;
      try { list = (await json(exec, ["ls", "--json"])).terminals ?? []; } catch { return; }
      const live = list.filter((t) => t.agent === "claude-code" && t.state === "live");
      for (const t of live) {
        const signature = `${t.name ?? ""}|${t.where ?? ""}`;
        try {
          let hit = pids.get(t.address);
          if (hit?.signature !== signature) hit = null;
          let id = hit && JSON.parse((await readTextFile(`${home}/.claude/sessions/${hit.pid}.json`)) ?? "null")?.sessionId;
          if (!id) { // new terminal, renamed, or its claude restarted
            const pid = (await json(exec, ["get", t.address, "--json"])).foreground?.pid;
            if (!pid) continue;
            hit = { signature, pid };
            pids.set(t.address, hit);
            id = JSON.parse((await readTextFile(`${home}/.claude/sessions/${pid}.json`)) ?? "null")?.sessionId;
          }
          if (id) known.set(id, { label: t.name || t.where || t.address, agent: t.agent, seen: now });
        } catch { /* one odd terminal doesn't hide the others */ }
      }
      const addresses = new Set(list.map((t) => t.address));
      for (const a of pids.keys()) if (!addresses.has(a)) pids.delete(a);
      for (const [id, v] of known) if (now - v.seen > DAY) known.delete(id);
    },
  };
}

export const agentText = (a) => (a ? `${a.label} · ${a.agent}` : null);
