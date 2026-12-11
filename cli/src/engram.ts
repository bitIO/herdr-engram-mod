// Read-only access to engram's local store (internal engram 3.7.x schema).
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export type FeedEvent = {
  id: string; // unique across kinds: o:<observation id>, p:<prompt id>, s:/e:<session id>, c:<relation id>
  kind: "saved" | "updated" | "deleted" | "prompt" | "started" | "ended" | "conflict"; // conflict: all projects only
  project: string;
  at: number; // epoch ms
  title: string; // prompt: its text; started: the directory; ended: the session summary
  type: string;
  topic: string;
  revision: number;
  snippet: string;
  sessionId: string;
  sessionStarted: number | null;
  sessionEnded: number | null;
  pinned: boolean; // observations only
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
  // all is set in the all-projects scope: the workspace's own project (if any) and how many events the cap left out.
  | { project: string; events: FeedEvent[]; savedToday: number; conflict: Conflict | null; all?: { workspace: string | null; older: number } }
  | { project: null; cwd: string };

export type Detail = {
  id: string; // the feed event id
  kind: FeedEvent["kind"];
  at: number;
  created: number | null; // observations: first save
  recordId: string; // observation or prompt id, or session id
  title: string; // observations only
  type: string;
  topic: string;
  scope: string;
  project: string;
  revision: number;
  sessionId: string;
  directory: string; // sessions only
  body: string;
  previous: { version: number; content: string } | null; // the revision before this one, if engram kept it
  pinned: boolean;
  judgment: string | null; // observations: sync id of the newest pending conflict they are part of, to judge it
};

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

type Directory = { project: string; directory: string };

const DIRECTORIES_SQL =
  "select project, directory, max(substr(started_at,1,19)) as last from sessions where project <> '' and directory <> '' group by project, directory order by last desc";

// Same directory data as engram's /projects: the closest ancestor of cwd wins, then the latest session below it.
function matchProject(rows: Directory[], cwd: string, home: string): string | null {
  // $HOME and / contain everything, so they only ever match exactly.
  const broad = (dir: string) => dir === home || dir === "";
  const dirs = rows.map((r) => ({ project: r.project, dir: r.directory.replace(/\/+$/, "") }));
  const at = cwd.replace(/\/+$/, "");
  const above = dirs
    .filter((r) => r.dir === at || (!broad(r.dir) && within(at, r.dir)))
    .sort((a, b) => b.dir.length - a.dir.length); // stable: latest first among equals
  return (above[0] ?? (broad(at) ? undefined : dirs.find((r) => within(r.dir, at))))?.project ?? null;
}

export async function resolveProject(db: string, cwd: string, home = homedir()): Promise<string | null> {
  return matchProject(await query<Directory>(db, DIRECTORIES_SQL), cwd, home);
}

// The first of cwds (focused pane's folder first, then the workspace's) that belongs to an engram project; else the first.
export async function pickCwd(db: string, cwds: string[], home = homedir()): Promise<string> {
  const rows = await query<Directory>(db, DIRECTORIES_SQL);
  return cwds.find((cwd) => matchProject(rows, cwd, home)) ?? cwds[0];
}

export type Activity = {
  saved: number; // observations first saved in the last hour
  live: number; // open sessions with activity in the last 30 minutes, as in the app
  conflict: { total: number; title: string; oldTitle: string } | null;
};

export type Blocked = { name: string; count: number; ignored: boolean };
// blocked: the not-enrolled projects behind a degraded sync, ignored ones included; ignored: how many of them
export type Sync = { state: "ok" | "degraded" | "failing"; waiting: number; blocked: Blocked[]; ignored: number } | null; // null: no cloud sync

// The projects the user ignores in the sync alert: one JSON array of names, shared with the app. Never engram's data.
export const ignoreFile = (home = homedir()) => join(home, ".config", "herdr-engram", "ignored-projects.json");

export function readIgnored(file = ignoreFile()): string[] {
  try {
    const list = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(list) ? list.filter((n) => typeof n === "string") : [];
  } catch {
    return [];
  }
}

/** Adds the name to the list, or removes it when it is there. */
// shortcut: read-modify-write without a lock, so a simultaneous app+CLI toggle can lose one change; use an atomic rename if that matters.
export function toggleIgnored(name: string, file = ignoreFile()): string[] {
  const list = readIgnored(file);
  const next = list.includes(name) ? list.filter((n) => n !== name) : [...list, name];
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(next));
  return next;
}

/** The projects engram says block the sync ("not enrolled: name=count, ..."), or null when the wording isn't that. Names may hold spaces and dots. */
export function parseBlocked(message: string | null | undefined): { name: string; count: number }[] | null {
  const m = /not enrolled: (.+?)(?:\. |$)/s.exec(message ?? "");
  const pairs = m?.[1].split(", ").map((p) => /^(.+)=(\d+)$/s.exec(p));
  return pairs?.every(Boolean) ? pairs.map((p) => ({ name: p![1], count: Number(p![2]) })) : null;
}

/** The app's syncStatus: degraded only because of ignored projects counts as ok. */
export function syncStatus(raw: { lifecycle: string; failures: number; waiting: number; message?: string | null }, ignored: string[]): NonNullable<Sync> {
  if (raw.failures > 0 || raw.lifecycle === "failing") return { state: "failing", waiting: raw.waiting, blocked: [], ignored: 0 };
  if (raw.lifecycle !== "degraded") return { state: "ok", waiting: raw.waiting, blocked: [], ignored: 0 };
  const found = parseBlocked(raw.message);
  if (!found?.length) return { state: "degraded", waiting: raw.waiting, blocked: [], ignored: 0 }; // unknown wording: show degraded
  const blocked = found.map((b) => ({ ...b, ignored: ignored.includes(b.name) }));
  const active = blocked.filter((b) => !b.ignored);
  return { state: active.length ? "degraded" : "ok", waiting: active.reduce((n, b) => n + b.count, 0), blocked, ignored: blocked.length - active.length };
}

export async function readSync(db: string, ignored = readIgnored()): Promise<Sync> {
  const [row] = await query<{ sync: string | null }>(db, SYNC_SQL);
  return row.sync ? syncStatus(JSON.parse(row.sync), ignored) : null;
}

const SYNC_SQL_OBJECT = `select json_object('lifecycle', lifecycle, 'failures', consecutive_failures, 'message', coalesce(nullif(reason_message, ''), last_error),
  'waiting', (select count(*) from sync_mutations where target_key = 'cloud' and acked_at is null and disposition = 'pending'))
  from sync_state where target_key = 'cloud'`;
const SYNC_SQL = `select (${SYNC_SQL_OBJECT}) as sync`;

// What the sidebar tokens need, for any number of workspaces, in a fixed number of queries.
export async function readStatus(db: string, cwds: string[], home = homedir(), ignored = readIgnored()) {
  const rows = await query<Directory>(db, DIRECTORIES_SQL);
  const projects = cwds.map((cwd) => matchProject(rows, cwd, home));
  const since = "datetime('now','-30 minutes')";
  const [row] = await query<{ saved: string; live: string; conflicts: string; sync: string | null }>(
    db,
    `select
       (select json_group_object(project, n) from (select project, count(*) as n from observations
          where created_at >= datetime('now','-1 hour') and deleted_at is null and project <> '' group by project)) as saved,
       (select json_group_object(project, n) from (select project, count(*) as n from sessions
          where ended_at is null and project <> '' and id in (
            select id from sessions where started_at >= ${since}
            union select session_id from observations where created_at >= ${since} or updated_at >= ${since} or deleted_at >= ${since}
            union select session_id from user_prompts where created_at >= ${since})
          group by project)) as live,
       (select json_group_array(json_object('project', project, 'total', total, 'title', title, 'oldTitle', oldTitle)) from (
          select n.project, count(*) over (partition by n.project) as total, substr(n.title,1,200) as title, substr(o.title,1,200) as oldTitle,
            row_number() over (partition by n.project order by substr(r.created_at,1,19) desc, r.id desc) as nth
          from memory_relations r
          join observations n on n.sync_id = r.source_id and n.deleted_at is null
          join observations o on o.sync_id = r.target_id and o.deleted_at is null
          where r.judgment_status = 'pending' and r.superseded_at is null) where nth = 1) as conflicts,
       (${SYNC_SQL_OBJECT}) as sync`,
  );
  const saved: Record<string, number> = JSON.parse(row.saved);
  const live: Record<string, number> = JSON.parse(row.live);
  const conflicts: (NonNullable<Activity["conflict"]> & { project: string })[] = JSON.parse(row.conflicts);
  const sync: Sync = row.sync ? syncStatus(JSON.parse(row.sync), ignored) : null;
  const activity = projects.map((p): Activity | null =>
    p === null ? null : { saved: saved[p] ?? 0, live: live[p] ?? 0, conflict: conflicts.find((c) => c.project === p) ?? null });
  return { activity, sync };
}

type Row = {
  total: number; project: string | null; id: string; kind: FeedEvent["kind"]; at: string; title: string | null; type: string; topic: string | null;
  revision: number; snippet: string; session_id: string; started_at: string | null; ended_at: string | null; pinned: number;
};

type ConflictRow = Omit<Conflict, "at" | "topic"> & {
  at: string; topic: string | null; relationId: number; project: string | null; sessionId: string; snippet: string;
};

// Reads the base tables: engram doesn't write sync_mutations for every change. One entry per
// observation, showing its latest change; updated_at also moves without a revision, so that isn't an update.
export async function readFeed(db: string, cwd: string, limit = 100, all = false): Promise<Snapshot> {
  const workspace = await resolveProject(db, cwd);
  if (!all && workspace === null) return { project: null, cwd };
  const project = all ? "all projects" : workspace!;
  const mine = all ? "1" : `project = ${quote(project)}`;
  // Compare to the second: only some engram timestamps carry a fraction.
  // rank and seq break same-second ties: a session ends after, and starts before, what happened in it.
  const rows = await query<Row>(
    db,
    `with feed as (
       select case when deleted_at is not null then 'deleted' when revision_count > 1 then 'updated' else 'saved' end as kind,
         'o:' || id as id, coalesce(deleted_at, case when revision_count > 1 then updated_at else created_at end) as at,
         title, type, topic_key as topic, revision_count as revision, substr(content,1,300) as snippet, session_id, project,
         1 as rank, id as seq, pinned
       from observations where ${mine}
       union all
       select 'prompt', 'p:' || id, created_at, substr(content,1,300), '', null, 0, '', session_id, project, 1, id, 0
       from user_prompts where ${mine}
       union all
       select 'started', 's:' || id, started_at, directory, '', null, 0, '', id, project, 0, rowid, 0
       from sessions where ${mine}
       union all
       select 'ended', 'e:' || id, ended_at, substr(summary,1,300), '', null, 0, '', id, project, 2, rowid, 0
       from sessions where ${mine} and ended_at is not null
     )
     select count(*) over () as total, f.project, f.kind, f.id, f.at, f.title, f.type, f.topic, f.revision, f.snippet, f.pinned, f.session_id, s.started_at, s.ended_at
     from feed f left join sessions s on s.id = f.session_id
     order by substr(f.at,1,19) desc, f.rank desc, f.seq desc limit ${Math.trunc(limit)}`,
  );
  const pending = await query<ConflictRow>(
    db,
    `select count(*) over () as total, r.created_at as at, coalesce(nullif(r.relation,'pending'),'') as relation, r.confidence,
       r.id as relationId, n.project, n.session_id as sessionId, substr(n.content,1,300) as snippet,
       n.topic_key as topic, n.title, n.type, o.id as oldId, o.title as oldTitle, o.type as oldType
     from memory_relations r
     join observations n on n.sync_id = r.source_id and n.deleted_at is null
     join observations o on o.sync_id = r.target_id and o.deleted_at is null
     where r.judgment_status = 'pending' and r.superseded_at is null and ${all ? "1" : `n.${mine}`}
     order by substr(r.created_at,1,19) desc, r.id desc limit ${all ? Math.trunc(limit) : 1}`,
  );
  const [today] = await query<{ n: number }>(
    db,
    `select count(*) as n from observations
     where ${mine} and deleted_at is null
       and created_at >= datetime('now','localtime','start of day','utc')`,
  );
  const events: FeedEvent[] = rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    project: r.project ?? "",
    at: parseUtc(r.at) ?? 0,
    title: r.title ?? "",
    type: r.type,
    topic: r.topic ?? "",
    revision: r.revision,
    snippet: r.snippet,
    sessionId: r.session_id,
    sessionStarted: parseUtc(r.started_at),
    sessionEnded: parseUtc(r.ended_at),
    pinned: !!r.pinned,
  }));
  const newest = pending[0];
  const conflict: Conflict | null = newest
    ? {
        total: newest.total, at: parseUtc(newest.at) ?? 0, relation: newest.relation, confidence: newest.confidence,
        topic: newest.topic ?? "", title: newest.title, type: newest.type,
        oldId: newest.oldId, oldTitle: newest.oldTitle, oldType: newest.oldType,
      }
    : null;
  if (!all) return { project, savedToday: today.n, conflict, events };
  // All projects pins nothing: every pending conflict is a line of the log, outside the event cap.
  const conflicts = pending.map((c): FeedEvent => ({
    id: `c:${c.relationId}`, kind: "conflict", project: c.project ?? "", at: parseUtc(c.at) ?? 0, title: c.title ?? "",
    type: c.type ?? "", topic: c.topic ?? "", revision: 0, snippet: c.snippet ?? "", sessionId: c.sessionId,
    sessionStarted: null, sessionEnded: null, pinned: false,
  }));
  return {
    project,
    savedToday: today.n,
    conflict,
    events: [...conflicts, ...events].sort((a, b) => b.at - a.at), // stable: a conflict leads its second
    all: { workspace, older: (rows[0]?.total ?? 0) - rows.length },
  };
}

type DetailRow = {
  kind: FeedEvent["kind"]; at: string | null; created: string | null; recordId: string; title: string | null;
  type: string | null; topic: string | null; scope: string | null; project: string | null; revision: number;
  sessionId: string; directory: string | null; body: string | null; pinned: number; judgment: string | null;
};

// judgment: sql for the sync id of the pending conflict to judge from this memory
const observationSql = (where: string, judgment = PENDING_OF) => `select case when deleted_at is not null then 'deleted' when revision_count > 1 then 'updated' else 'saved' end as kind,
      coalesce(deleted_at, case when revision_count > 1 then updated_at else created_at end) as at, created_at as created,
      cast(id as text) as recordId, title, type, topic_key as topic, scope, project, revision_count as revision,
      session_id as sessionId, '' as directory, content as body, pinned, (${judgment}) as judgment
    from observations where ${where}`;

const PENDING_OF = `select r.sync_id from memory_relations r where r.judgment_status = 'pending' and r.superseded_at is null
  and (r.source_id = observations.sync_id or r.target_id = observations.sync_id) order by r.id desc limit 1`;

const DETAIL_SQL: Record<string, (key: string) => string> = {
  o: (key) => observationSql(`id = ${quote(key)}`),
  // A conflict opens the newer memory of the pair.
  c: (key) => observationSql(`deleted_at is null and sync_id = (select source_id from memory_relations where id = ${quote(key)})`,
    `select sync_id from memory_relations where id = ${quote(key)} and judgment_status = 'pending' and superseded_at is null`),
  p: (key) => `select 'prompt' as kind, created_at as at, null as created, cast(id as text) as recordId, '' as title,
      '' as type, '' as topic, '' as scope, project, 0 as revision, session_id as sessionId, '' as directory, content as body, 0 as pinned, null as judgment
    from user_prompts where id = ${quote(key)}`,
  s: (key) => `select 'started' as kind, started_at as at, null as created, id as recordId, '' as title, '' as type,
      '' as topic, '' as scope, project, 0 as revision, id as sessionId, directory, summary as body, 0 as pinned, null as judgment
    from sessions where id = ${quote(key)}`,
  e: (key) => `select 'ended' as kind, ended_at as at, null as created, id as recordId, '' as title, '' as type,
      '' as topic, '' as scope, project, 0 as revision, id as sessionId, directory, summary as body, 0 as pinned, null as judgment
    from sessions where id = ${quote(key)} and ended_at is not null`,
};

// The whole record behind a feed event; null once engram no longer has it.
export async function readDetail(db: string, id: string): Promise<Detail | null> {
  const [row] = await query<DetailRow>(db, DETAIL_SQL[id[0]](id.slice(2)));
  if (!row) return null;
  let previous: Detail["previous"] = null;
  if ((id[0] === "o" || id[0] === "c") && row.revision > 1) {
    // History is a nicety: the memory stays readable without it.
    [previous = null] = await query<NonNullable<Detail["previous"]>>(
      db,
      `select version, content from observation_versions
       where observation_id = ${quote(row.recordId)} and version < ${Math.trunc(row.revision)} order by version desc limit 1`,
    ).catch(() => []);
  }
  return {
    ...row,
    id,
    at: parseUtc(row.at) ?? 0,
    created: parseUtc(row.created),
    title: row.title ?? "",
    type: row.type ?? "",
    topic: row.topic ?? "",
    scope: row.scope ?? "",
    project: row.project ?? "",
    directory: row.directory ?? "",
    pinned: !!row.pinned,
    judgment: row.judgment ?? null,
    body: row.body ?? "",
    previous,
  };
}
