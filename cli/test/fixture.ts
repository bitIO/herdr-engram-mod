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
    create table observations (id integer primary key, sync_id text, title text, type text);
    create table sync_mutations (seq integer primary key autoincrement, entity text, entity_key text, op text,
      payload text, project text, occurred_at text);`);
  return {
    dir, db, sql,
    session(id: string, project: string, directory: string, startedAgo = 0, endedAgo: number | null = null) {
      sql(`insert into sessions values (${q(id)}, ${q(project)}, ${q(directory)}, ${q(stamp(startedAgo))},
        ${q(endedAgo === null ? null : stamp(endedAgo))})`);
    },
    mutation(m: { project: string; key: string; entity?: string; op?: string; ago?: number; payload?: object }) {
      sql(`insert into sync_mutations (entity, entity_key, op, payload, project, occurred_at) values (
        ${q(m.entity ?? "observation")}, ${q(m.key)}, ${q(m.op ?? "upsert")},
        ${q(JSON.stringify(m.payload ?? {}))}, ${q(m.project)}, ${q(stamp(m.ago ?? 0))})`);
    },
  };
}
