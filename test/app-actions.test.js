import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { RELATIONS, setPinned, judge } from "../app/mods/engram/actions.js";
import { hasEngram, startEngram } from "./engram-server.js";

const run = promisify(execFile);
// Like herdr-app's exec: the user's environment, so ENGRAM_PORT reaches the script.
const exec = async (cmd, args) => {
  try { return { code: 0, ...(await run(cmd, args)) }; } catch (e) { return { code: e.code, stdout: e.stdout ?? "", stderr: e.stderr ?? "" }; }
};
const sql = (db, q) => execFileSync("sqlite3", ["-readonly", db, q], { encoding: "utf8" }).trim();

let server;
before(async () => { if (hasEngram) { server = await startEngram(); process.env.ENGRAM_PORT = String(server.port); } });
after(() => server?.stop());

test("the app offers every relation engram accepts", { skip: !hasEngram }, async () => {
  const accepted = ["related", "compatible", "scoped", "conflicts_with", "supersedes", "not_conflict"];
  assert.deepEqual(RELATIONS.map(([r]) => r).sort(), accepted.sort());
  // engram itself names the list when given a bad verb: same set.
  const bad = await fetch(`http://127.0.0.1:${server.port}/conflicts/judge`, { method: "POST", body: JSON.stringify({ judgment_id: "x", relation: "bogus" }) });
  const { error } = await bad.json();
  for (const r of accepted) assert.ok(error.includes(r), r);
});

test("pin and unpin go through the API and show in the database", { skip: !hasEngram }, async () => {
  await setPinned(exec, 1, true);
  assert.equal(sql(server.db, "select pinned from observations where id = 1"), "1");
  await setPinned(exec, 1, false);
  assert.equal(sql(server.db, "select pinned from observations where id = 1"), "0");
  await assert.rejects(setPinned(exec, 999, true), /refused it/);
});

test("judging a conflict records the relation and takes it off the pending list", { skip: !hasEngram }, async () => {
  const id = sql(server.db, "select sync_id from memory_relations where judgment_status = 'pending'");
  assert.match(id, /^rel-/);
  await assert.rejects(judge(exec, id, "bogus"), /Unknown relation/);
  assert.equal(sql(server.db, "select count(*) from memory_relations where judgment_status = 'pending'"), "1");
  await judge(exec, id, "supersedes");
  assert.equal(sql(server.db, `select relation || ' ' || judgment_status from memory_relations where sync_id = '${id}'`), "supersedes judged");
  await assert.rejects(judge(exec, "rel-nope", "related"), /refused it/);
});

test("an unreachable API gives a clear message", async () => {
  const saved = process.env.ENGRAM_PORT;
  process.env.ENGRAM_PORT = "1"; // nothing listens there
  try {
    await assert.rejects(setPinned(exec, 1, true), /Can't reach engram's HTTP API.*Nothing was changed/);
  } finally {
    if (saved === undefined) delete process.env.ENGRAM_PORT; else process.env.ENGRAM_PORT = saved;
  }
});

test("the token never appears in the process arguments", { skip: !hasEngram }, async () => {
  const seen = [];
  const spy = async (cmd, args, o) => { seen.push(args.join(" ")); return exec(cmd, args, o); };
  process.env.ENGRAM_HTTP_TOKEN = "s3cret-token";
  try { await setPinned(spy, 1, false); } finally { delete process.env.ENGRAM_HTTP_TOKEN; }
  assert.ok(!seen.join().includes("s3cret-token"));
});
