// Read-only access to engram's local store (internal engram 3.7.x schema).
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export type FeedEvent = {
  id: number; // observations.id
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
  id: number; kind: FeedEvent["kind"]; at: string; title: string; type: string; topic: string | null;
  revision: number; snippet: string; session_id: string; started_at: string | null; ended_at: string | null;
};

// Reads the base tables: engram doesn't write sync_mutations for every change. One entry per
// observation, showing its latest change; updated_at also moves without a revision, so that isn't an update.
export async function readFeed(db: string, cwd: string, limit = 100): Promise<Snapshot> {
  const project = await resolveProject(db, cwd);
  if (project === null) return { project: null, cwd };
  const rows = await query<Row>(
    db,
    `select o.id,
       case when o.deleted_at is not null then 'deleted' when o.revision_count > 1 then 'updated' else 'saved' end as kind,
       coalesce(o.deleted_at, case when o.revision_count > 1 then o.updated_at else o.created_at end) as at,
       o.title, o.type, o.topic_key as topic, o.revision_count as revision,
       substr(o.content,1,300) as snippet, o.session_id, s.started_at, s.ended_at
     from observations o left join sessions s on s.id = o.session_id
     where o.project = ${quote(project)}
     order by at desc, o.id desc limit ${Math.trunc(limit)}`,
  );
  const [today] = await query<{ n: number }>(
    db,
    `select count(*) as n from observations
     where project = ${quote(project)} and deleted_at is null
       and created_at >= datetime('now','localtime','start of day','utc')`,
  );
  return {
    project,
    savedToday: today.n,
    events: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      at: parseUtc(r.at) ?? 0,
      title: r.title || "(untitled)",
      type: r.type,
      topic: r.topic ?? "",
      revision: r.revision,
      snippet: r.snippet,
      sessionId: r.session_id,
      sessionStarted: parseUtc(r.started_at),
      sessionEnded: parseUtc(r.ended_at),
    })),
  };
}
