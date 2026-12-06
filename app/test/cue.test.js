import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadFeed, projectSwitched, sqliteArgs } from "../feed.js";

const run = promisify(execFile);
const db = join(mkdtempSync(join(tmpdir(), "engram-cue-")), "engram.db");
await run("sqlite3", [db, `
  create table sessions (id text primary key, project text, directory text, started_at text, ended_at text, summary text);
  create table observations (id integer primary key, sync_id text, session_id text, type text, title text, content text, project text, scope text,
    topic_key text, revision_count integer, created_at text, updated_at text, deleted_at text);
  create table user_prompts (id integer primary key, sync_id text, session_id text, content text, project text, created_at text);
  create table memory_relations (sync_id text, source_id text, target_id text, relation text, confidence real, judgment_status text, superseded_at text, created_at text);
  create table sync_state (target_key text, lifecycle text, consecutive_failures integer, last_success_at text);
  insert into sessions values ('s1','alpha','/w/alpha',datetime('now'),null,null),('s2','beta','/w/beta',datetime('now'),null,null);`]);
const query = async (sql) => (await run("sqlite3", sqliteArgs(db, sql))).stdout;
const read = async (folder, all = false) => ({ ...(await loadFeed(query, { all, folder, home: "/h", now: Date.now() })), all, folder });

test("no cue on first load or when refreshing the same project", async () => {
  const a = await read("/w/alpha");
  assert.equal(projectSwitched(null, a), false);
  assert.equal(projectSwitched(a, await read("/w/alpha")), false);
});

test("cue when focusing a pane of another project", async () => {
  assert.equal(projectSwitched(await read("/w/alpha"), await read("/w/beta")), true);
});

test("no cue when toggling between project and all, or when no project resolves", async () => {
  const a = await read("/w/alpha"), all = await read("/w/alpha", true), none = await read("/nowhere");
  assert.equal(projectSwitched(a, all), false);
  assert.equal(projectSwitched(all, a), false);
  assert.equal(projectSwitched(a, none), false);
});
