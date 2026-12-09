// An isolated `engram serve` on a temp ENGRAM_DATA_DIR and a free port, seeded with two memories and one pending conflict.
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const hasEngram = (() => { try { execFileSync("engram", ["version"], { stdio: "ignore" }); return true; } catch { return false; } })();

const freePort = () => new Promise((resolve) => {
  const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

export async function startEngram() {
  const dir = mkdtempSync(join(tmpdir(), "engram-api-"));
  const port = await freePort();
  const child = spawn("engram", ["serve", String(port)], { env: { ...process.env, ENGRAM_DATA_DIR: dir }, stdio: "ignore" });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/health`)).ok) break; } catch {}
    if (i > 100) throw new Error("engram serve did not start");
    await new Promise((r) => setTimeout(r, 100));
  }
  const post = (path, body) => fetch(url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  await post("/sessions", { id: "s1", project: "p", directory: "/tmp/p" });
  await post("/observations", { session_id: "s1", type: "decision", title: "Poll engram db every second", content: "We poll the database every second", project: "p", topic_key: "arch/poll" });
  await post("/observations", { session_id: "s1", type: "decision", title: "Watch the WAL file not poll", content: "We watch the WAL instead of polling database", project: "p", topic_key: "arch/poll2" });
  await post("/conflicts/scan", { project: "p", apply: true });
  return {
    port, db: join(dir, "engram.db"),
    stop() { child.kill(); rmSync(dir, { recursive: true, force: true }); },
  };
}
