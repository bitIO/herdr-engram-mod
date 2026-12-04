import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { dbPath, parseUtc, readFeed, resolveProject } from "../src/engram.ts";
import { fixture } from "./fixture.ts";

function seeded() {
  const f = fixture();
  f.session("aaaa1111", "app", "/w/app", 360_000);
  f.session("bbbb2222", "other", "/w/other", 360_000);
  const obs = (title: string, rev: number) => ({
    session_id: "aaaa1111", title, type: "bugfix", topic_key: "bug/x", revision_count: rev, content: "body",
  });
  f.mutation({ project: "app", key: "obs-1", ago: 3000, payload: obs("First", 1) });
  f.mutation({ project: "other", key: "obs-9", payload: obs("Elsewhere", 1) });
  f.mutation({ project: "app", key: "p-1", entity: "prompt", payload: { content: "a prompt" } });
  f.mutation({ project: "app", key: "obs-1", ago: 2000, payload: obs("First, revised", 2) });
  f.sql("insert into observations (sync_id, title, type) values ('obs-2', 'Gone', 'decision')");
  f.mutation({ project: "app", key: "obs-2", op: "delete", payload: { session_id: "aaaa1111", title: "", type: "", revision_count: 0 } });
  return f;
}

test("feed holds only the workspace project's observation changes, newest first, by kind", async () => {
  const feed = await readFeed(seeded().db, "/w/app/sub");
  assert.ok(feed.project);
  assert.equal(feed.project, "app");
  assert.deepEqual(feed.events.map((e) => [e.kind, e.title]), [
    ["deleted", "Gone"], ["updated", "First, revised"], ["saved", "First"],
  ]);
  assert.equal(feed.events[0].type, "decision");
  assert.equal(feed.events[1].topic, "bug/x");
  assert.equal(feed.savedToday <= 1, true);
});

test("a new change shows up on the next read", async () => {
  const f = seeded();
  const read = async () => {
    const feed = await readFeed(f.db, "/w/app");
    assert.ok(feed.project);
    return feed;
  };
  const before = await read();
  f.mutation({ project: "app", key: "obs-3", payload: { session_id: "aaaa1111", title: "Fresh", revision_count: 1 } });
  const after = await read();
  assert.equal(after.events[0].title, "Fresh");
  assert.equal(after.events.length, before.events.length + 1);
  assert.equal(after.savedToday, before.savedToday + 1);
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
  f.sql("drop table sync_mutations");
  await assert.rejects(readFeed(f.db, "/w/app"), /unsupported engram schema/);
});

test("timestamps are read as UTC, and the data dir is configurable", () => {
  assert.equal(parseUtc("2026-11-30 10:23:25.872983000"), Date.UTC(2026, 10, 30, 10, 23, 25));
  assert.equal(parseUtc(null), null);
  assert.equal(dbPath({ ENGRAM_DATA_DIR: "/x" }), "/x/engram.db");
});
