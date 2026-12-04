import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { dbPath, parseUtc, readDetail, readFeed, resolveProject } from "../src/engram.ts";
import { fixture, stamp } from "./fixture.ts";

function seeded() {
  const f = fixture();
  f.session("aaaa1111", "app", "/w/app", 360_000);
  f.session("bbbb2222", "other", "/w/other", 360_000);
  const base = { project: "app", session: "aaaa1111", type: "bugfix", topic: "bug/x", content: "body" };
  f.observation({ ...base, title: "First", createdAgo: 3000 });
  f.observation({ ...base, project: "other", title: "Elsewhere" });
  f.observation({ ...base, title: "Revised", revision: 2, createdAgo: 9000, updatedAgo: 2000 });
  // updated_at moved without a new revision: still the original save.
  f.observation({ ...base, title: "Touched", createdAgo: 5000, updatedAgo: 0 });
  f.observation({ ...base, title: "Gone", revision: 2, createdAgo: 9000, updatedAgo: 4000, deletedAgo: 1000 });
  return f;
}

test("feed holds one entry per observation of the workspace project, latest change first", async () => {
  const feed = await readFeed(seeded().db, "/w/app/sub");
  assert.ok(feed.project);
  assert.equal(feed.project, "app");
  assert.deepEqual(feed.events.map((e) => [e.kind, e.title]), [
    ["deleted", "Gone"], ["updated", "Revised"], ["saved", "First"], ["saved", "Touched"], ["started", "/w/app"],
  ]);
  assert.equal(new Set(feed.events.map((e) => e.id)).size, 5);
  assert.equal(feed.events[1].topic, "bug/x");
  assert.equal(feed.events[1].sessionId, "aaaa1111");
});

test("changes show up on the next read without duplicating entries", async () => {
  const f = seeded();
  const read = async () => {
    const feed = await readFeed(f.db, "/w/app");
    assert.ok(feed.project);
    return feed;
  };
  const before = await read();
  f.observation({ project: "app", session: "aaaa1111", title: "Fresh" });
  const saved = await read();
  assert.equal(saved.events[0].title, "Fresh");
  assert.equal(saved.events.length, before.events.length + 1);
  assert.equal(saved.savedToday, before.savedToday + 1);
  f.sql(`update observations set revision_count = 2, updated_at = '${stamp(-1000)}' where title = 'First'`);
  const updated = await read();
  assert.deepEqual([updated.events[0].kind, updated.events[0].title], ["updated", "First"]);
  assert.equal(updated.events.length, saved.events.length);
});

test("sessions and prompts of the project join the feed in time order", async () => {
  const f = fixture();
  f.session("s1", "app", "/w/app", 9000, 1000, "Wrapped up");
  f.session("s2", "other", "/w/other", 9000, 1000);
  f.prompt("app", "s1", "show conflicts first", 5000);
  f.prompt("other", "s2", "elsewhere", 5000);
  f.observation({ project: "app", session: "s1", title: "Saved", createdAgo: 3000 });
  const feed = await readFeed(f.db, "/w/app");
  assert.ok(feed.project);
  assert.deepEqual(feed.events.map((e) => [e.kind, e.title, e.sessionId]), [
    ["ended", "Wrapped up", "s1"], ["saved", "Saved", "s1"], ["prompt", "show conflicts first", "s1"], ["started", "/w/app", "s1"],
  ]);
  assert.equal(new Set(feed.events.map((e) => e.id)).size, 4);
  assert.ok(feed.events.every((e) => e.sessionStarted && e.sessionEnded && e.at > 0));
  assert.equal(feed.conflict, null);
});

test("a fractional started_at sorts below a prompt from the same second", async () => {
  const f = fixture();
  f.session("s1", "app", "/w/app");
  f.sql("update sessions set started_at = '2026-12-04 15:02:35.317928000'");
  f.prompt("app", "s1", "first prompt");
  f.sql("update user_prompts set created_at = '2026-12-04 15:02:35'");
  const feed = await readFeed(f.db, "/w/app");
  assert.ok(feed.project);
  assert.deepEqual(feed.events.map((e) => e.kind), ["prompt", "started"]);
});

test("only pending conflicts of the project are reported: newest one plus the total", async () => {
  const f = fixture();
  f.session("s1", "app", "/w/app");
  for (const title of ["Old", "New", "Newer"]) f.observation({ project: "app", title, type: "decision", topic: "arch/feed" });
  f.observation({ project: "other", title: "Foreign" });
  f.observation({ project: "app", title: "Dead", deletedAgo: 0 });
  f.relation("New", "Old", { createdAgo: 9000 });
  f.relation("Newer", "Old", { createdAgo: 1000, relation: "supersedes", confidence: 0.82 });
  f.relation("New", "Newer", { status: "judged" });
  f.relation("New", "Newer", { status: "orphaned" });
  f.relation("New", "Newer", { supersededAgo: 0 });
  f.relation("Foreign", "Old");
  f.relation("Dead", "Old");
  const feed = await readFeed(f.db, "/w/app");
  assert.ok(feed.project && feed.conflict);
  const { at, oldId, ...conflict } = feed.conflict;
  assert.deepEqual(conflict, {
    total: 2, relation: "supersedes", confidence: 0.82, topic: "arch/feed", title: "Newer", type: "decision",
    oldTitle: "Old", oldType: "decision",
  });
  assert.equal(oldId, 1);
  assert.ok(at > 0);
});

test("feed is capped", async () => {
  const feed = await readFeed(seeded().db, "/w/app", 2);
  assert.ok(feed.project);
  assert.equal(feed.events.length, 2);
});

test("workspace cwd maps to a project through session directories", async () => {
  const f = fixture();
  f.session("1", "everything", "/home/me", 0);
  f.session("2", "old-name", "/w/repo", 9000);
  f.session("3", "repo", "/w/repo", 1000);
  f.session("4", "nested", "/w/repo/packages/n", 5000);
  f.session("5", "mono", "/w/mono/deep", 0);
  f.session("6", "quo'te", "/w/quote", 0);
  const at = (cwd: string) => resolveProject(f.db, cwd, "/home/me");
  assert.equal(await at("/w/repo"), "repo"); // latest session wins
  assert.equal(await at("/w/repo/packages/n/src"), "nested"); // closest ancestor
  assert.equal(await at("/w/mono"), "mono"); // only a session below
  assert.equal(await at("/w/repo-other"), null); // not a path prefix
  assert.equal(await at("/home/me/unrelated"), null); // home never swallows
  assert.equal(await at("/home/me"), "everything");
  assert.equal(await at("/"), null);
  const feed = await readFeed(f.db, "/w/quote");
  assert.equal(feed.project, "quo'te");
});

test("reading never changes the database", async () => {
  const f = seeded();
  const dump = () => f.sql(".dump");
  const before = dump();
  const bytes = readFileSync(f.db);
  await readFeed(f.db, "/w/app");
  assert.equal(dump(), before);
  assert.deepEqual(readFileSync(f.db), bytes);
});

test("missing database and changed schema degrade with a clear message", async () => {
  const f = fixture();
  await assert.rejects(readFeed(join(f.dir, "nope.db"), "/w"), /engram database not found/);
  f.session("1", "app", "/w/app");
  f.sql("drop table observations");
  await assert.rejects(readFeed(f.db, "/w/app"), /unsupported engram schema/);
});

test("timestamps are read as UTC, and the data dir is configurable", () => {
  assert.equal(parseUtc("2026-11-30 10:23:25.872983000"), Date.UTC(2026, 10, 30, 10, 23, 25));
  assert.equal(parseUtc(null), null);
  assert.equal(dbPath({ ENGRAM_DATA_DIR: "/x" }), "/x/engram.db");
});

test("every feed event opens into its full record", async () => {
  const f = fixture();
  const long = `line one\n${"y".repeat(2000)}`;
  f.session("it's", "app", "/w/app", 9000, 1000, "Wrapped up");
  f.prompt("app", "it's", long, 5000);
  f.observation({ project: "app", session: "it's", title: "Revised", content: long, topic: "a/b", revision: 3, createdAgo: 8000, updatedAgo: 2000 });
  f.observation({ project: "app", session: "it's", title: "Gone", content: "was here", deletedAgo: 500 });
  f.sql("insert into observation_versions (observation_id, content, version) values (1, 'v1', 1), (1, 'v2', 2)");
  const feed = await readFeed(f.db, "/w/app");
  assert.ok(feed.project);
  const all = await Promise.all(feed.events.map(async (e) => ({ e, d: await readDetail(f.db, e.id) })));
  for (const { e, d } of all) assert.deepEqual([d?.id, d?.kind, d?.at, d?.project], [e.id, e.kind, e.at, "app"]);
  const by = Object.fromEntries(all.map(({ d }) => [d!.kind, d!]));
  assert.equal(by.updated.body, long);
  assert.deepEqual([by.updated.title, by.updated.topic, by.updated.scope, by.updated.revision], ["Revised", "a/b", "project", 3]);
  assert.deepEqual(by.updated.previous, { version: 2, content: "v2" });
  assert.equal(by.prompt.body, long);
  assert.equal(by.deleted.body, "was here");
  assert.deepEqual([by.started.directory, by.ended.body], ["/w/app", "Wrapped up"]);
  f.sql("drop table observation_versions");
  assert.equal((await readDetail(f.db, by.updated.id))?.previous, null);
  f.sql("delete from observations");
  assert.equal(await readDetail(f.db, by.updated.id), null);
  assert.equal(await readDetail(f.db, "p:1 or 1=1"), null);
});

test("all projects: every project's events and conflicts in one newest-first log, then back", async () => {
  const f = fixture();
  f.session("s1", "app", "/w/app", 9000);
  f.session("s2", "other", "/w/other", 8000);
  f.observation({ project: "app", session: "s1", title: "Old", createdAgo: 7000 });
  f.observation({ project: "other", session: "s2", title: "New", content: "newer memory", revision: 2, createdAgo: 6000, updatedAgo: 3000 });
  f.prompt("app", "s1", "hi", 1000);
  f.relation("New", "Old", { createdAgo: 5_000_000 });
  const own = await readFeed(f.db, "/w/app");
  assert.ok(own.project);
  assert.ok(own.events.every((e) => e.project === "app") && !own.all && !own.conflict);
  const feed = await readFeed(f.db, "/w/app", 100, true);
  assert.ok(feed.project);
  assert.deepEqual(feed.events.map((e) => [e.kind, e.project]), [
    ["prompt", "app"], ["updated", "other"], ["saved", "app"], ["started", "other"], ["started", "app"], ["conflict", "other"],
  ]);
  assert.deepEqual([feed.savedToday >= own.savedToday, feed.conflict?.total, feed.all], [true, 1, { workspace: "app", older: 0 }]);
  // The cap counts what it leaves out, and never drops a pending conflict.
  const capped = await readFeed(f.db, "/w/app", 2, true);
  assert.ok(capped.project);
  assert.deepEqual([capped.events.map((e) => e.kind), capped.all?.older], [["prompt", "updated", "conflict"], 3]);
  // A workspace engram doesn't know still sees everything.
  const unmapped = await readFeed(f.db, "/elsewhere", 100, true);
  assert.ok(unmapped.project);
  assert.deepEqual([unmapped.events.length, unmapped.all?.workspace], [6, null]);
  const detail = await readDetail(f.db, feed.events[5].id);
  assert.deepEqual([detail?.id, detail?.title, detail?.project, detail?.body], [feed.events[5].id, "New", "other", "newer memory"]);
});
