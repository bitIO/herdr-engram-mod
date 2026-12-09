import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, NOW, HOME } from "../fixtures/app-engram.js";
import { loadFeed, loadDetail, buildModel, resolveProject, sqliteArgs, feedSql, explain, parseTime, age, markdown } from "../app/mods/engram/feed.js";

const dir = mkdtempSync(join(tmpdir(), "engram-app-"));
const db = fixture(dir);
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));

const query = async (sql) => execFileSync("sqlite3", sqliteArgs(db, sql), { encoding: "utf8" });
const load = (options) => loadFeed(query, { all: false, folder: `${HOME}/dev/alpha/src`, home: HOME, now: NOW, ...options });
const events = (model) => model.groups.flatMap((g) => g.sessions.flatMap((s) => s.events));

test("defaults to the project of the active space's folder", async () => {
  const { project, model } = await load();
  assert.equal(project, "alpha");
  assert.deepEqual(new Set(model.groups.flatMap((g) => g.sessions.map((s) => s.project))), new Set(["alpha"]));
});

test("feed holds every event type of the last 24h, grouped by session and recency", async () => {
  const { model } = await load();
  assert.deepEqual(model.groups.map((g) => [g.label, g.sessions.map((s) => s.name)]), [["Now", ["session live"]], ["Last hour", ["session done"]]]);
  const [live] = model.groups[0].sessions, [done] = model.groups[1].sessions;
  assert.equal(live.live, true);
  assert.equal(live.meta, "started 6m ago");
  assert.deepEqual(live.events.map((e) => [e.label, e.when]), [["Saved", "18s"], ["Prompt", "2m"], ["Updated", "4m"]]);
  assert.equal(live.more, 3); // the update's own Saved, a Deleted and the Started
  assert.equal(done.live, false);
  assert.equal(done.meta, "ended 41m ago");
  assert.deepEqual(done.events.map((e) => [e.label, e.title]), [["Ended", "Mapped schema"], ["Saved", "Token overflow"], ["Started", "in alpha"]]);
  assert.deepEqual(live.events[0].meta, ["decision", "arch/feed", "rev 1"]);
  assert.equal(live.events[0].snippet, "What: watch the WAL");
  assert.equal(live.events[1].title, '"show conflicts first"');
});

test("counts, pinned pending conflicts, sync word and footer note", async () => {
  const { model } = await load();
  assert.deepEqual(model.counts, { Saved: 3, Updated: 1, Prompts: 1, Sessions: 2, Conflicts: 1 });
  assert.deepEqual(model.attention.map((c) => [c.title, c.old, c.relation, c.confidence]), [["Watch the WAL", "Token overflow", null, 0.82]]);
  assert.equal(events(model).some((e) => e.kind === "conflict"), false);
  assert.equal(model.sync, "degraded");
  assert.equal(model.note, "last change 18s ago");
});

test("all projects: every project, conflicts as cards in their session", async () => {
  const { project, model } = await load({ all: true });
  assert.equal(project, null);
  assert.deepEqual(model.counts, { Saved: 4, Updated: 1, Prompts: 1, Sessions: 3, Conflicts: 1 });
  assert.deepEqual(model.attention, []);
  assert.ok(events(model).some((e) => e.kind === "conflict"));
  assert.ok(model.groups.flatMap((g) => g.sessions).some((s) => s.project === "beta"));
  assert.equal(model.note, "2 projects active today");
});

test("filtered by type: only that kind is listed, counts and status stay whole", async () => {
  const { model, filtered } = await load();
  const listed = (m) => events(m).map((e) => e.label);
  for (const [type, labels] of [["Saved", ["Saved", "Saved", "Saved"]], ["Updated", ["Updated"]], ["Prompts", ["Prompt"]], ["Sessions", ["Ended", "Started", "Started"]]]) {
    const m = filtered(type);
    assert.deepEqual(listed(m).sort(), labels.sort(), type);
    assert.deepEqual([m.counts, m.sync, m.live, m.note, m.attention], [model.counts, model.sync, model.live, model.note, []], type);
  }
  assert.deepEqual([filtered("Conflicts").attention.length, listed(filtered("Conflicts"))], [1, []]); // the only one is pinned
  const all = await load({ all: true });
  assert.deepEqual(listed(all.filtered("Conflicts")), ["Conflict"]);
  assert.equal(all.filtered("Sessions").groups.flatMap((g) => g.sessions).length, all.model.counts.Sessions);
});

test("filtered by type: older conflicts, quiet sessions and long sessions are all reachable", () => {
  const at = (s) => new Date(NOW - s * 1000).toISOString().replace("T", " ").slice(0, 19);
  const raw = {
    events: Array.from({ length: 25 }, (_, i) => ({ entity: "prompt", key: `p${i}`, op: "save", project: "alpha", at: at(i), session: "s", content: "x" })),
    conflicts: ["new", "old"].map((key, i) => ({ key, at: at(i), title: key, old: "x", project: "alpha", session: "s" })),
    sessions: [{ id: "s", started: at(200000), ended: null }],
  };
  const [prompts] = buildModel(raw, NOW, false, "Prompts").groups[0].sessions;
  assert.deepEqual([prompts.events.length, prompts.more], [20, 5]);
  const conflicts = buildModel(raw, NOW, false, "Conflicts");
  assert.deepEqual([conflicts.attention.map((c) => c.key), events(conflicts).map((c) => c.key)], [["new", "old"], ["old"]]);
  const [quiet] = buildModel(raw, NOW, false, "Sessions").groups[0].sessions; // no start or end today
  assert.deepEqual([quiet.events, quiet.more], [[], 0]);
  assert.deepEqual(buildModel(raw, NOW, false, "Updated").groups, []);
});

test("all projects: a pending conflict is never cut by the card or session caps", async () => {
  const crowded = mkdtempSync(join(dir, "crowded-"));
  const path = fixture(crowded);
  // Make the conflict older than everything in its session, then bury that session under 30 newer ones.
  execFileSync("sqlite3", [path, `
    update memory_relations set created_at = '2026-12-04 11:00:00' where sync_id = 'r1';
    with recursive n(i) as (select 1 union all select i + 1 from n where i < 30)
    insert into user_prompts select null, 'busy' || i, 'busy-' || i, 'hi', 'beta', '2026-12-04 11:59:59' from n;
  `]);
  const read = async (sql) => execFileSync("sqlite3", sqliteArgs(path, sql), { encoding: "utf8" });
  const { model } = await loadFeed(read, { all: true, home: HOME, now: NOW });
  const sessions = model.groups.flatMap((g) => g.sessions);
  const live = sessions.find((s) => s.name === "session live");
  assert.deepEqual(live.events.map((e) => e.label), ["Saved", "Prompt", "Conflict"]);
  assert.equal(live.more, 4);
  assert.equal(sessions.length, 30);
  assert.equal(model.hidden, 3);
});

test("folder to project: deepest directory wins, home never swallows, unknown is null", async () => {
  const rows = [
    { project: "everything", directory: HOME, last: "2" },
    { project: "alpha", directory: `${HOME}/dev/alpha`, last: "1" },
    { project: "nested", directory: `${HOME}/dev/alpha/nested/`, last: "1" },
  ];
  assert.equal(resolveProject(`${HOME}/dev/alpha/nested/x`, HOME, rows), "nested");
  assert.equal(resolveProject(`${HOME}/dev/alphabet`, HOME, rows), null);
  assert.equal(resolveProject(`${HOME}/wt/alpha`, HOME, rows), "alpha");
  assert.equal(resolveProject(HOME, HOME, rows), "everything");
  assert.equal(resolveProject(null, HOME, rows), null);
  assert.deepEqual(await load({ folder: "/nowhere" }), { project: null, model: null });
});

test("a hostile project name is only a string", async () => {
  const out = JSON.parse(await query(feedSql("x' or '1'='1", NOW)));
  assert.deepEqual([out.events, out.conflicts], [[], []]);
});

test("reading is read-only: the database is untouched and writes are refused", async () => {
  const before = readFileSync(db);
  await load();
  await load({ all: true });
  assert.throws(() => execFileSync("sqlite3", sqliteArgs(db, "delete from observations"), { stdio: "pipe" }), /readonly/);
  assert.deepEqual(readFileSync(db), before);
});

test("schema changes and a missing database get a clear message", async () => {
  const other = join(dir, "other.db");
  execFileSync("sqlite3", [other, "create table sessions(id)"]);
  const fail = async (path) => {
    try { execFileSync("sqlite3", sqliteArgs(path, feedSql(null, NOW)), { stdio: "pipe" }); } catch (e) { return explain(String(e.stderr), path); }
  };
  assert.match(await fail(other), /layout changed/);
  assert.match(await fail(join(dir, "missing.db")), /Can't open/);
});

test("engram timestamps are UTC, with or without fractions", () => {
  assert.equal(parseTime("2026-12-04 12:00:00"), NOW);
  assert.equal(parseTime("2026-12-04 12:00:00.000000123"), NOW);
  assert.deepEqual([5_000, 120_000, 7_200_000, 172_800_000].map(age), ["5s", "2m", "2h", "2d"]);
});

test("every feed event, and the pinned conflict, resolves to its full record", async () => {
  const { model } = await load();
  for (const e of [...events(model), ...model.attention]) assert.ok(await loadDetail(query, e), e.id);
  assert.deepEqual([model.pushed, model.live], ["3s", 1]);
});

test("observation detail: full content, metadata, what the revision added, no remote images", async () => {
  const d = await loadDetail(query, { entity: "observation", key: "o2" });
  assert.equal(d.ref, "Observation #2");
  assert.equal(d.body, "retry on busy\n**Fix**: add a timeout\n[x](http://tracker.invalid/p.png)");
  assert.deepEqual(d.rows, [["Type", "decision"], ["Topic", "arch/feed"], ["Project", "alpha, project scope"], ["Saved", "2026-12-04 11:56:00 UTC"], ["Created", "2026-12-04 11:55:00 UTC"], ["Revision", "3"]]);
  assert.deepEqual(d.revision, { label: "Rev 2 → 3", text: "Added: Fix: add a timeout" });
});

test("prompt, session, conflict and deleted details; gone and hostile keys are null", async () => {
  const get = (entity, key) => loadDetail(query, { entity, key });
  assert.equal((await get("prompt", "p1")).body, "show conflicts first");
  assert.equal((await get("session", "done-1")).body, "Mapped schema");
  const conflict = await get("conflict", "r1");
  assert.equal(conflict.body, "**What**:\nwatch the WAL");
  assert.match(conflict.other.label, /Token overflow/);
  assert.ok((await get("observation", "o4")).rows.some(([label]) => label === "Deleted"));
  assert.equal(await get("observation", "nope"), null);
  assert.equal(await get("observation", "x' or '1'='1"), null);
});

test("a database without revision history still shows the memory", async () => {
  const path = fixture(mkdtempSync(join(dir, "old-")));
  execFileSync("sqlite3", [path, "drop table observation_versions"]);
  const d = await loadDetail(async (sql) => execFileSync("sqlite3", sqliteArgs(path, sql), { encoding: "utf8", stdio: "pipe" }), { entity: "observation", key: "o2" });
  assert.equal(d.revision, null);
  assert.match(d.body, /add a timeout/);
});

test("no remote image survives repeated bangs", () => {
  assert.equal(markdown("!![x](http://t.invalid/p.png) !!![y](u)"), "[x](http://t.invalid/p.png) [y](u)");
});
