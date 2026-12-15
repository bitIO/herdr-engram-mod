// The app's blocked-project view: the read (grouping, type filter) and the edit/delete writes.
// Writes run against a real engram on a temp ENGRAM_DATA_DIR and a free port; never the real store or 7437.
import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { deleteObservation, editObservation } from "../../app/mods/engram/actions.js";
import { buildProject, loadProject, sqliteArgs } from "../../app/mods/engram/feed.js";

const hasEngram = spawnSync("engram", ["version"]).status === 0;
const ROWS = [
  { id: 3, type: "decision", title: "C", content: "c" }, { id: 2, type: "bugfix", title: "B", content: "b" },
  { id: 1, type: "decision", title: "A", content: "a" }, { id: 4, type: null, title: "D", content: "d" },
];

test("a project's memories group into sections by type, and the filter keeps one", () => {
  const all = buildProject(ROWS);
  assert.deepEqual(all.types, [{ type: "decision", count: 2 }, { type: "bugfix", count: 1 }, { type: "other", count: 1 }]);
  assert.deepEqual(all.groups.map((g) => [g.type, g.items.map((i) => i.id)]), [["decision", [3, 1]], ["bugfix", [2]], ["other", [4]]]);
  const one = buildProject(ROWS, "bugfix");
  assert.equal(one.types.length, 3, "the chips stay while filtered");
  assert.deepEqual(one.groups.map((g) => g.type), ["bugfix"]);
  assert.equal(buildProject(ROWS, "gone").groups.length, 3, "a filter on a type with no memories left shows all");
});

const freePort = () => new Promise<number>((resolve) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address() as { port: number };
    s.close(() => resolve(port));
  });
});
const post = (port: number, path: string, body: object) =>
  fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", body: JSON.stringify(body) }).then((r) => r.json());

async function engram(t: TestContext, serve = true) {
  const dir = mkdtempSync(join(tmpdir(), "engram-project-"));
  const port = await freePort();
  assert.notEqual(port, 7437);
  const env = { ...process.env, ENGRAM_DATA_DIR: dir, ENGRAM_PORT: String(port), ENGRAM_HTTP_TOKEN: "" };
  // What herdr's exec gives the mod: { code, stdout, stderr }.
  const exec = (cmd: string, args: string[]) => new Promise((resolve) =>
    execFile(cmd, args, { env }, (e, stdout, stderr) => resolve({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, stdout, stderr })));
  const query = async (sql: string) => (await exec("sqlite3", sqliteArgs(join(dir, "engram.db"), sql)) as { stdout: string }).stdout;
  if (!serve) return { exec, query, port };
  const server = spawn("engram", ["serve", String(port)], { env, stdio: "ignore" });
  t.after(() => server.kill());
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  await post(port, "/sessions", { id: "s1", project: "blocked one", directory: "/w/b" });
  await post(port, "/sessions", { id: "s2", project: "other", directory: "/w/o" });
  for (const [project, session_id, type, title] of [["blocked one", "s1", "decision", "First"], ["blocked one", "s1", "bugfix", "Second"], ["other", "s2", "decision", "Elsewhere"]]) {
    await post(port, "/observations", { session_id, type, title, content: `${title} body`, project });
  }
  return { exec, query, port };
}

test("the project query lists only that project's live memories, by type", { skip: !hasEngram }, async (t) => {
  const e = await engram(t);
  const rows = await loadProject(e.query, "blocked one");
  assert.deepEqual(rows.map((r: { title: string }) => r.title).sort(), ["First", "Second"]);
  assert.deepEqual(buildProject(rows, "bugfix").groups.map((g) => g.items.map((i: { title: string }) => i.title)), [["Second"]]);
  assert.deepEqual(await loadProject(e.query, "it's nobody's"), [], "a quote in the name can't break the query");
});

test("edit changes title and content through the API, and the next read shows them", { skip: !hasEngram }, async (t) => {
  const e = await engram(t);
  const [first] = (await loadProject(e.query, "blocked one")).filter((r: { title: string }) => r.title === "First");
  await editObservation(e.exec, first.id, "blocked one", { title: "First, edited", content: "New body" });
  const again = (await loadProject(e.query, "blocked one")).find((r: { id: number }) => r.id === first.id);
  assert.deepEqual([again.title, again.content, again.type], ["First, edited", "New body", "decision"]);
  await assert.rejects(editObservation(e.exec, first.id, "other", { title: "x", content: "y" }), /refused/, "another project owns it");
  await assert.rejects(editObservation(e.exec, first.id, "blocked one", { title: " ", content: "y" }), /title/);
  assert.equal((await loadProject(e.query, "blocked one")).find((r: { id: number }) => r.id === first.id).title, "First, edited");
});

test("delete removes the memory from the next read and leaves the others", { skip: !hasEngram }, async (t) => {
  const e = await engram(t);
  const rows = await loadProject(e.query, "blocked one");
  await assert.rejects(deleteObservation(e.exec, rows[0].id, "other"), /refused/);
  assert.equal((await loadProject(e.query, "blocked one")).length, 2, "a wrong owner deletes nothing");
  await deleteObservation(e.exec, rows[0].id, "blocked one");
  assert.deepEqual((await loadProject(e.query, "blocked one")).map((r: { id: number }) => r.id), [rows[1].id]);
  assert.equal((await loadProject(e.query, "other")).length, 1);
});

test("with engram's API unreachable, edit and delete say so", async (t) => {
  const e = await engram(t, false); // a free port with nothing listening
  await assert.rejects(editObservation(e.exec, 1, "p", { title: "t", content: "c" }), /Can't reach engram/);
  await assert.rejects(deleteObservation(e.exec, 1, "p"), /Can't reach engram/);
});
