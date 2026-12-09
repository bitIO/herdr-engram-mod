// Writes go through engram's HTTP API. Real engram on a temp ENGRAM_DATA_DIR and a free port; never the real store or 7437.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { judge, RELATIONS, setPin } from "../src/api.ts";
import { readDetail, readFeed } from "../src/engram.ts";

const root = join(import.meta.dirname, "..");
const hasEngram = spawnSync("engram", ["version"]).status === 0;

const freePort = () => new Promise<number>((resolve) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address() as { port: number };
    s.close(() => resolve(port));
  });
});
const post = (port: number, path: string, body: object) =>
  fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", body: JSON.stringify(body) }).then((r) => r.json());

// Isolated engram with project "app": a session and a pinnable pair of memories, "Newer" in conflict with "Older".
async function engram(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "engram-api-"));
  const port = await freePort();
  assert.notEqual(port, 7437);
  const env = { ...process.env, ENGRAM_DATA_DIR: dir, ENGRAM_PORT: String(port), ENGRAM_HTTP_TOKEN: "" };
  const server = spawn("engram", ["serve", String(port)], { env, stdio: "ignore" });
  t.after(() => server.kill());
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  await post(port, "/sessions", { id: "s1", project: "app", directory: "/w/app" });
  for (const title of ["Older", "Newer"]) await post(port, "/observations", { session_id: "s1", type: "decision", title, content: `${title} body`, project: "app" });
  const db = join(dir, "engram.db");
  // engram proposes conflicts itself; here one is created in the temp store (never a real one) to have one to judge.
  execFileSync("sqlite3", [db, `insert into memory_relations (sync_id, source_id, target_id, relation, judgment_status)
    select 'rel-1', n.sync_id, o.sync_id, 'pending', 'pending' from observations n, observations o where n.title = 'Newer' and o.title = 'Older'`]);
  return { dir, port, env, db };
}

test("pin and unpin go through the API and show in the next read", { skip: !hasEngram }, async (t) => {
  const e = await engram(t);
  await setPin("1", true, e.env);
  assert.equal((await readDetail(e.db, "o:1"))?.pinned, true);
  const feed = await readFeed(e.db, "/w/app");
  assert.equal(feed.project && feed.events.find((x) => x.id === "o:1")?.pinned, true);
  await setPin("1", false, e.env);
  assert.equal((await readDetail(e.db, "o:1"))?.pinned, false);
});

test("every relation in the list is accepted, and a resolved conflict leaves the pending list", { skip: !hasEngram }, async (t) => {
  const e = await engram(t);
  assert.equal((await readDetail(e.db, "o:2"))?.judgment, "rel-1");
  assert.equal((await readDetail(e.db, "o:1"))?.judgment, "rel-1", "the older memory belongs to the conflict too");
  assert.equal((await readFeed(e.db, "/w/app")).project && (await readFeed(e.db, "/w/app") as { conflict: unknown }).conflict !== null, true);
  for (const [relation] of RELATIONS) {
    execFileSync("sqlite3", [e.db, "update memory_relations set judgment_status='pending', relation='pending' where id=1"]);
    await judge("rel-1", relation, e.env);
    assert.equal(execFileSync("sqlite3", ["-readonly", e.db, "select relation||judgment_status from memory_relations"], { encoding: "utf8" }).trim(), `${relation}judged`);
  }
  assert.equal((await readDetail(e.db, "o:2"))?.judgment, null);
  assert.equal((await readFeed(e.db, "/w/app") as { conflict: unknown }).conflict, null);
});

test("an unreachable or refusing API is a clear error that changes nothing", { skip: !hasEngram }, async (t) => {
  const e = await engram(t);
  const dead = { ...e.env, ENGRAM_PORT: String(await freePort()) };
  await assert.rejects(setPin("1", true, dead), /not reachable.*Nothing was changed/);
  await assert.rejects(judge("rel-1", "related", dead), /not reachable/);
  await assert.rejects(judge("nope", "related", e.env), /refused it/);
  assert.equal((await readDetail(e.db, "o:1"))?.pinned, false);
  assert.equal((await readDetail(e.db, "o:1"))?.judgment, "rel-1");
});

test("requests carry the method, path, body and bearer token", async () => {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c)).on("end", () => {
      seen.push(`${req.method} ${req.url} ${req.headers.authorization ?? "-"} ${body}`);
      res.end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const env = { ENGRAM_PORT: String((server.address() as { port: number }).port) };
  await setPin("7", true, env);
  await setPin("7", false, { ...env, ENGRAM_HTTP_TOKEN: "sekrit" });
  await judge("rel-9", "scoped", env);
  server.close();
  assert.deepEqual(seen, [
    "PUT /observations/7/pin - ",
    "DELETE /observations/7/pin Bearer sekrit ",
    'POST /conflicts/judge - {"judgment_id":"rel-9","relation":"scoped"}',
  ]);
});

test("pane: p pins, r picks a relation and confirms before writing, an offline API shows a message", { skip: !hasEngram, timeout: 30_000 }, async (t) => {
  const e = await engram(t);
  const child = spawn(process.execPath, ["src/pane.ts"], {
    cwd: root, env: { ...e.env, HERDR_PLUGIN_CONTEXT_JSON: '{"workspace_cwd":"/w/app"}', ENGRAM_FEED_CWD: "/w/app" },
  });
  t.after(() => child.kill());
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  const until = (needle: string) => new Promise<void>((resolve) => {
    const timer = setInterval(() => strip(out).includes(needle) && (clearInterval(timer), resolve()), 50);
    t.after(() => clearInterval(timer));
  });
  const press = async (key: string, needle: string) => {
    out = "";
    child.stdin.write(key);
    await until(needle);
  };
  await until("Newer");
  await press("\r", "r  resolve"); // the newest memory, Newer, is part of the conflict
  await press("p", "★ pinned");
  await press("p", "p  pin");
  await press("r", "Resolve this conflict as:");
  await press("\x1b[B", "▸ conflicts_with");
  await press("\r", "Record this conflict as conflicts_with?");
  const pending = () => execFileSync("sqlite3", ["-readonly", e.db, "select judgment_status from memory_relations"], { encoding: "utf8" }).trim();
  assert.equal(pending(), "pending", "nothing is written before confirming");
  await press("\x1b", "r  resolve");
  assert.equal(pending(), "pending");
  await press("r", "Resolve this conflict as:");
  await press("\r", "Record this conflict as supersedes?");
  await press("y", "Conflict resolved as supersedes.");
  assert.equal(pending(), "judged");
  // the re-read drops the resolve key from the footer
  for (let i = 0; i < 100 && /r {2}resolve/.test(strip(out).trimEnd().split("\r\n").at(-1)!); i++) await new Promise((r) => setTimeout(r, 50));
  assert.doesNotMatch(strip(out).trimEnd().split("\r\n").at(-1)!, /resolve/);
});
