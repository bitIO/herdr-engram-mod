// Temp-dir engram database with the 3.7.x columns the feed reads. Never the real one.
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const q = (v: string | null) => (v === null ? "null" : `'${v.replaceAll("'", "''")}'`);
export const stamp = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString().replace("T", " ").replace("Z", "000000");

export function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "engram-fixture-"));
  const db = join(dir, "engram.db");
  const sql = (s: string) => execFileSync("sqlite3", [db, s], { encoding: "utf8" });
  sql(`pragma journal_mode=wal;
    create table sessions (id text primary key, project text, directory text, started_at text, ended_at text, summary text);
    create table observations (id integer primary key autoincrement, session_id text, type text, title text, content text,
      project text, scope text default 'project', topic_key text, revision_count integer, pinned integer not null default 0, created_at text, updated_at text, deleted_at text, sync_id text);
    create table observation_versions (id integer primary key autoincrement, observation_id integer, content text, version integer);
    create table user_prompts (id integer primary key autoincrement, session_id text, content text, project text, created_at text);
    create table memory_relations (id integer primary key autoincrement, sync_id text, source_id text, target_id text, relation text,
      confidence real, judgment_status text, superseded_at text, created_at text);
    create table sync_state (target_key text primary key, lifecycle text, consecutive_failures integer, reason_message text, last_error text);
    create table sync_mutations (seq integer primary key autoincrement, target_key text, acked_at text, disposition text);`);
  return {
    dir, db, sql,
    session(id: string, project: string, directory: string, startedAgo = 0, endedAgo: number | null = null,
      summary: string | null = null) {
      sql(`insert into sessions values (${q(id)}, ${q(project)}, ${q(directory)}, ${q(stamp(startedAgo))},
        ${q(endedAgo === null ? null : stamp(endedAgo))}, ${q(summary)})`);
    },
    prompt(project: string, session: string, content: string, createdAgo = 0) {
      sql(`insert into user_prompts (session_id, content, project, created_at)
        values (${q(session)}, ${q(content)}, ${q(project)}, ${q(stamp(createdAgo))})`);
    },
    sync(lifecycle: string, failures = 0, waiting = 0, message: string | null = null) {
      sql(`insert or replace into sync_state values ('cloud', ${q(lifecycle)}, ${failures}, ${q(message)}, null); delete from sync_mutations;
        insert into sync_mutations (target_key, acked_at, disposition) values ('cloud', 'x', 'pending');
        ${"insert into sync_mutations (target_key, disposition) values ('cloud', 'pending');".repeat(waiting)}`);
    },
    // source/target are observation titles; their sync_id is the title.
    relation(source: string, target: string, o: { status?: string; relation?: string; confidence?: number; supersededAgo?: number; createdAgo?: number } = {}) {
      sql(`insert into memory_relations (sync_id, source_id, target_id, relation, confidence, judgment_status, superseded_at, created_at)
        values ('rel-' || (select count(*) + 1 from memory_relations), ${q(source)}, ${q(target)}, ${q(o.relation ?? "pending")}, ${o.confidence ?? "null"}, ${q(o.status ?? "pending")},
        ${q(o.supersededAgo === undefined ? null : stamp(o.supersededAgo))}, ${q(stamp(o.createdAgo ?? 0))})`);
    },
    observation(o: { project: string; title: string; session?: string; type?: string; content?: string; topic?: string;
      revision?: number; createdAgo?: number; updatedAgo?: number; deletedAgo?: number }) {
      const created = stamp(o.createdAgo ?? 0);
      sql(`insert into observations (session_id, type, title, content, project, topic_key, revision_count, created_at,
        updated_at, deleted_at, sync_id) values (${q(o.session ?? "")}, ${q(o.type ?? "decision")}, ${q(o.title)}, ${q(o.content ?? "")},
        ${q(o.project)}, ${q(o.topic ?? null)}, ${o.revision ?? 1}, ${q(created)},
        ${q(o.updatedAgo === undefined ? created : stamp(o.updatedAgo))},
        ${q(o.deletedAgo === undefined ? null : stamp(o.deletedAgo))}, ${q(o.title)})`);
    },
  };
}
