// Read-only access to engram's local store (internal engram 3.7.x schema).
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export type FeedEvent = {
  id: string; // unique across kinds: o:<observation id>, p:<prompt id>, s:/e:<session id>
  kind: "saved" | "updated" | "deleted" | "prompt" | "started" | "ended";
  at: number; // epoch ms
  title: string; // prompt: its text; started: the directory; ended: the session summary
  type: string;
  topic: string;
  revision: number;
  snippet: string;
  sessionId: string;
  sessionStarted: number | null;
  sessionEnded: number | null;
};

export type Conflict = {
  total: number; // pending relations; the other fields describe the newest one
  at: number;
  relation: string; // "" until someone proposes one
  confidence: number | null;
  topic: string;
  title: string;
  type: string;
  oldId: number;
  oldTitle: string;
  oldType: string;
};

export type Snapshot =
  | { project: string; events: FeedEvent[]; savedToday: number; conflict: Conflict | null }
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
    "select project, directory, max(substr(started_at,1,19)) as last from sessions where project <> '' and directory <> '' group by project, directory order by last desc",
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
  id: string; kind: FeedEvent["kind"]; at: string; title: string | null; type: string; topic: string | null;
  revision: number; snippet: string; session_id: string; started_at: string | null; ended_at: string | null;
};

type ConflictRow = Omit<Conflict, "at" | "topic"> & { at: string; topic: string | null };

// Reads the base tables: engram doesn't write sync_mutations for every change. One entry per
// observation, showing its latest change; updated_at also moves without a revision, so that isn't an update.
export async function readFeed(db: string, cwd: string, limit = 100): Promise<Snapshot> {
  const project = await resolveProject(db, cwd);
  if (project === null) return { project: null, cwd };
  const mine = `project = ${quote(project)}`;
  // Compare to the second: only some engram timestamps carry a fraction.
  // rank and seq break same-second ties: a session ends after, and starts before, what happened in it.
  const rows = await query<Row>(
    db,
    `with feed as (
       select case when deleted_at is not null then 'deleted' when revision_count > 1 then 'updated' else 'saved' end as kind,
         'o:' || id as id, coalesce(deleted_at, case when revision_count > 1 then updated_at else created_at end) as at,
         title, type, topic_key as topic, revision_count as revision, substr(content,1,300) as snippet, session_id,
         1 as rank, id as seq
       from observations where ${mine}
       union all
       select 'prompt', 'p:' || id, created_at, substr(content,1,300), '', null, 0, '', session_id, 1, id
       from user_prompts where ${mine}
       union all
       select 'started', 's:' || id, started_at, directory, '', null, 0, '', id, 0, rowid
       from sessions where ${mine}
       union all
       select 'ended', 'e:' || id, ended_at, substr(summary,1,300), '', null, 0, '', id, 2, rowid
       from sessions where ${mine} and ended_at is not null
     )
     select f.kind, f.id, f.at, f.title, f.type, f.topic, f.revision, f.snippet, f.session_id, s.started_at, s.ended_at
     from feed f left join sessions s on s.id = f.session_id
     order by substr(f.at,1,19) desc, f.rank desc, f.seq desc limit ${Math.trunc(limit)}`,
  );
  const [conflict] = await query<ConflictRow>(
    db,
    `select count(*) over () as total, r.created_at as at, coalesce(nullif(r.relation,'pending'),'') as relation, r.confidence,
       n.topic_key as topic, n.title, n.type, o.id as oldId, o.title as oldTitle, o.type as oldType
     from memory_relations r
     join observations n on n.sync_id = r.source_id and n.deleted_at is null
     join observations o on o.sync_id = r.target_id and o.deleted_at is null
     where r.judgment_status = 'pending' and r.superseded_at is null and n.${mine}
     order by substr(r.created_at,1,19) desc, r.id desc limit 1`,
  );
  const [today] = await query<{ n: number }>(
    db,
    `select count(*) as n from observations
     where ${mine} and deleted_at is null
       and created_at >= datetime('now','localtime','start of day','utc')`,
  );
  return {
    project,
    savedToday: today.n,
    conflict: conflict ? { ...conflict, at: parseUtc(conflict.at) ?? 0, topic: conflict.topic ?? "" } : null,
    events: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      at: parseUtc(r.at) ?? 0,
      title: r.title ?? "",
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
