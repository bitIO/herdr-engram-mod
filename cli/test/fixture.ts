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
    create table sessions (id text primary key, project text, directory text, started_at text, ended_at text);
    create table observations (id integer primary key autoincrement, session_id text, type text, title text, content text,
      project text, topic_key text, revision_count integer, created_at text, updated_at text, deleted_at text);`);
  return {
    dir, db, sql,
    session(id: string, project: string, directory: string, startedAgo = 0, endedAgo: number | null = null) {
      sql(`insert into sessions values (${q(id)}, ${q(project)}, ${q(directory)}, ${q(stamp(startedAgo))},
        ${q(endedAgo === null ? null : stamp(endedAgo))})`);
    },
    observation(o: { project: string; title: string; session?: string; type?: string; content?: string; topic?: string;
      revision?: number; createdAgo?: number; updatedAgo?: number; deletedAgo?: number }) {
      const created = stamp(o.createdAgo ?? 0);
      sql(`insert into observations (session_id, type, title, content, project, topic_key, revision_count, created_at,
        updated_at, deleted_at) values (${q(o.session ?? "")}, ${q(o.type ?? "decision")}, ${q(o.title)}, ${q(o.content ?? "")},
        ${q(o.project)}, ${q(o.topic ?? null)}, ${o.revision ?? 1}, ${q(created)},
        ${q(o.updatedAgo === undefined ? created : stamp(o.updatedAgo))},
        ${q(o.deletedAgo === undefined ? null : stamp(o.deletedAgo))})`);
    },
  };
}
