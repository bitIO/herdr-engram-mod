import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

export const HOME = "/home/ada";
export const NOW = Date.parse("2026-12-04T12:00:00Z");
const ago = (seconds) => new Date(NOW - seconds * 1000).toISOString().replace("T", " ").slice(0, 19);

/** A small engram 3.7 database holding only the columns the mod reads. */
export function fixture(dir) {
  const path = join(dir, "engram.db");
  const db = new DatabaseSync(path);
  db.exec(`
    create table sessions(id text primary key, project text, directory text, started_at text, ended_at text, summary text);
    create table observations(sync_id text, session_id text, type text, title text, content text, project text, scope text,
      topic_key text, revision_count int, created_at text, updated_at text, deleted_at text);
    create table user_prompts(sync_id text, session_id text, content text, project text, created_at text);
    create table memory_relations(sync_id text, source_id text, target_id text, relation text, confidence real, judgment_status text, superseded_at text, created_at text);
    create table sync_state(target_key text, lifecycle text, consecutive_failures int);
  `);
  const insert = (table, ...values) => db.prepare(`insert into ${table} values (${values.map(() => "?")})`).run(...values);
  const session = (id, project, started, ended = null, summary = null) => insert("sessions", id, project, `${HOME}/dev/${project}`, ago(started), ended && ago(ended), summary);
  const obs = (id, sid, project, title, created, { rev = 1, updated = created, deleted = null, content = "" } = {}) =>
    insert("observations", id, sid, "decision", title, content, project, "project", "arch/feed", rev, ago(created), ago(updated), deleted && ago(deleted));
  session("live-1", "alpha", 360);
  session("done-1", "alpha", 3500, 2460, "Mapped schema");
  session("beta-1", "beta", 300);
  session("old-1", "alpha", 200000, 190000);
  obs("o1", "live-1", "alpha", "Watch the WAL", 18, { content: "**What**:\nwatch the WAL" });
  obs("o2", "live-1", "alpha", "SQLITE_BUSY", 300, { rev: 3, updated: 240 });
  obs("o3", "done-1", "alpha", "Token overflow", 3120);
  obs("o4", "live-1", "alpha", "Dropped idea", 200000, { deleted: 320 });
  obs("o5", "beta-1", "beta", "Rate limits", 60);
  obs("o6", "old-1", "alpha", "Ancient", 200000);
  insert("user_prompts", "p1", "live-1", "show conflicts first", "alpha", ago(120));
  insert("memory_relations", "r1", "o1", "o3", "pending", 0.82, "pending", null, ago(18));
  insert("memory_relations", "r2", "o2", "o3", "related", 0.5, "judged", null, ago(18));
  insert("memory_relations", "r3", "o2", "o4", "pending", 0.5, "pending", null, ago(18));
  insert("sync_state", "cloud", "degraded", 0);
  db.close();
  return path;
}
