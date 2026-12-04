// Read-only access to engram's local store (internal engram 3.7.x schema).
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export type FeedEvent = {
  seq: number;
  kind: "saved" | "updated" | "deleted";
  at: number; // epoch ms
  title: string;
  type: string;
  topic: string;
  revision: number;
  snippet: string;
  sessionId: string;
  sessionStarted: number | null;
  sessionEnded: number | null;
};

export type Snapshot =
  | { project: string; events: FeedEvent[]; savedToday: number }
  | { project: null; cwd: string };

export const dbPath = (env: NodeJS.ProcessEnv = process.env) =>
  join(env.ENGRAM_DATA_DIR || join(homedir(), ".engram"), "engram.db");

async function query<T>(db: string, sql: string): Promise<T[]> {
  if (!existsSync(db)) throw new Error(`engram database not found: ${db}`);
  try {
    const { stdout } = await run("sqlite3", ["-readonly", "-json", "-cmd", ".timeout 250", db, sql], {
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout.trim() ? JSON.parse(stdout) : [];
  } catch (error) {
    const detail = String((error as { stderr?: string }).stderr || (error as Error).message).trim();
    if (/no such (table|column)/.test(detail))
      throw new Error(`unsupported engram schema (expected engram 3.7.x): ${detail}`);
    throw new Error(`cannot read engram database: ${detail}`);
  }
}

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;

// engram timestamps are UTC without a zone, sometimes with fractional seconds.
export const parseUtc = (value: string | null | undefined) =>
  value ? Date.parse(`${value.slice(0, 19).replace(" ", "T")}Z`) : null;

const within = (child: string, parent: string) => child === parent || child.startsWith(`${parent}/`);

// Same directory data as engram's /projects: the closest ancestor of cwd wins, then the latest session below it.
export async function resolveProject(db: string, cwd: string, home = homedir()): Promise<string | null> {
  const rows = await query<{ project: string; directory: string }>(
    db,
    "select project, directory, max(started_at) as last from sessions where project <> '' and directory <> '' group by project, directory order by last desc",
  );
  // $HOME and / contain everything, so they only ever match exactly.
  const broad = (dir: string) => dir === home || dir === "";
  const dirs = rows.map((r) => ({ project: r.project, dir: r.directory.replace(/\/+$/, "") }));
  const at = cwd.replace(/\/+$/, "");
  const above = dirs
    .filter((r) => r.dir === at || (!broad(r.dir) && within(at, r.dir)))
    .sort((a, b) => b.dir.length - a.dir.length); // stable: latest first among equals
  return (above[0] ?? (broad(at) ? undefined : dirs.find((r) => within(r.dir, at))))?.project ?? null;
}

type Row = {
  seq: number; op: string; occurred_at: string; title: string | null; type: string | null;
  topic: string | null; revision: number | null; snippet: string | null; session_id: string | null;
  started_at: string | null; ended_at: string | null;
};

export async function readFeed(db: string, cwd: string, limit = 100): Promise<Snapshot> {
  const project = await resolveProject(db, cwd);
  if (project === null) return { project: null, cwd };
  const rows = await query<Row>(
    db,
    // Delete payloads carry empty title/type: take them from the soft-deleted row.
    `with m as (
       select seq, op, occurred_at, entity_key, payload from sync_mutations
       where project = ${quote(project)} and entity = 'observation' order by seq desc limit ${Math.trunc(limit)}
     )
     select m.seq, m.op, m.occurred_at,
       coalesce(nullif(json_extract(m.payload,'$.title'),''), o.title) as title,
       coalesce(nullif(json_extract(m.payload,'$.type'),''), o.type) as type,
       json_extract(m.payload,'$.topic_key') as topic,
       json_extract(m.payload,'$.revision_count') as revision,
       substr(json_extract(m.payload,'$.content'),1,300) as snippet,
       json_extract(m.payload,'$.session_id') as session_id,
       s.started_at, s.ended_at
     from m
     left join observations o on o.sync_id = m.entity_key
     left join sessions s on s.id = json_extract(m.payload,'$.session_id')
     order by m.seq desc`,
  );
  const [today] = await query<{ n: number }>(
    db,
    `select count(distinct entity_key) as n from sync_mutations
     where project = ${quote(project)} and entity = 'observation' and op = 'upsert'
       and occurred_at >= datetime('now','localtime','start of day','utc')
       and coalesce(json_extract(payload,'$.revision_count'),1) <= 1`,
  );
  return {
    project,
    savedToday: today.n,
    events: rows.map((r) => ({
      seq: r.seq,
      kind: r.op === "delete" ? "deleted" : (r.revision ?? 1) > 1 ? "updated" : "saved",
      at: parseUtc(r.occurred_at) ?? 0,
      title: r.title || "(title unavailable)",
      type: r.type ?? "",
      topic: r.topic ?? "",
      revision: r.revision ?? 0,
      snippet: r.snippet ?? "",
      sessionId: r.session_id ?? "",
      sessionStarted: parseUtc(r.started_at),
      sessionEnded: parseUtc(r.ended_at),
    })),
  };
}
