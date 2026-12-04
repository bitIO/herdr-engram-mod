// Pure feed logic: SQL over engram's database and rows -> view model. No herdr imports, so node can test it.

const DAY = 86_400_000, MINUTE = 60_000;
// shortcut: counts cover at most the newest EVENTS events of the last 24h; count in SQL if a day ever exceeds it.
const EVENTS = 2000, EVENTS_PER_SESSION = 3, SESSIONS = 30;

const quote = (s) => `'${String(s).replaceAll("\0", "").replaceAll("'", "''")}'`;

export const sqliteArgs = (db, sql) => ["-readonly", "-batch", "-noheader", "-list", "-init", "/dev/null", "-cmd", ".timeout 500", db, sql];

export const DIRECTORIES_SQL =
  "select json_group_array(json_object('project', project, 'directory', directory, 'last', last)) from (select project, directory, max(started_at) as last from sessions group by project, directory)";

const trim = (path) => path.replace(/\/+$/, "") || "/";

/** The engram project of a folder: the deepest session directory containing it, newest on ties. */
export function resolveProject(folder, home, rows) {
  if (!folder) return null;
  const at = trim(folder);
  let best = null;
  for (const row of rows) {
    if (!row.directory || !row.project) continue;
    const dir = trim(row.directory);
    // Home and / only count when you are exactly there: they contain every project.
    if (at !== dir && (dir === "/" || dir === trim(home) || !at.startsWith(`${dir}/`))) continue;
    if (!best || dir.length > best.length || (dir.length === best.length && row.last > best.last)) best = { project: row.project, length: dir.length, last: row.last };
  }
  if (best) return best.project;
  const name = at.split("/").pop();
  return rows.some((r) => r.project === name) ? name : null;
}

const stamp = (ms) => new Date(ms).toISOString().replace("T", " ").slice(0, 19);

/** One statement, one JSON object. project null means all projects.
 *  Reads the base tables: engram doesn't write sync_mutations for every project. */
export function feedSql(project, now) {
  const only = (column) => (project === null ? "" : ` and ${column} = ${quote(project)}`);
  const since = quote(stamp(now - DAY));
  const observation = (op, at, where) => `select 'observation' as entity, sync_id as key, '${op}' as op, project, ${at} as at, session_id as session, type,
      substr(title, 1, 200) as title, substr(content, 1, 200) as content, topic_key as topic, scope, ${op === "save" ? 1 : "revision_count"} as revision, null as summary, null as directory
    from observations where ${at} >= ${since} and ${where}${only("project")}`;
  const session = (op, at) => `select 'session', id, '${op}', project, ${at}, id, null, null, null, null, null, null, substr(summary, 1, 200), directory
    from sessions where ${at} >= ${since}${only("project")}`;
  return `with events as materialized (
  select * from (
    ${observation("save", "created_at", "deleted_at is null")}
    union all ${observation("update", "updated_at", "deleted_at is null and revision_count > 1")}
    union all ${observation("delete", "deleted_at", "1")}
    union all select 'prompt', sync_id, 'save', project, created_at, session_id, null, null, substr(content, 1, 200), null, null, null, null, null
      from user_prompts where created_at >= ${since}${only("project")}
    union all ${session("start", "started_at")}
    union all ${session("end", "ended_at")}
  ) order by at desc limit ${EVENTS}
), conflicts as materialized (
  select r.sync_id as key, r.relation, r.confidence, r.created_at as at, substr(s.title, 1, 200) as title, substr(t.title, 1, 200) as old,
    s.topic_key as topic, s.project, s.session_id as session
  from memory_relations r
  join observations s on s.sync_id = r.source_id and s.deleted_at is null
  join observations t on t.sync_id = r.target_id and t.deleted_at is null
  where r.judgment_status = 'pending' and r.superseded_at is null${only("s.project")}
  order by r.created_at desc limit 100
)
select json_object(
  'events', (select json_group_array(json_object('entity', entity, 'key', key, 'op', op, 'project', project, 'at', at, 'session', session,
    'type', type, 'title', title, 'content', content, 'topic', topic, 'scope', scope, 'revision', revision, 'summary', summary, 'directory', directory)) from events),
  'conflicts', (select json_group_array(json_object('key', key, 'relation', relation, 'confidence', confidence, 'at', at, 'title', title, 'old', old,
    'topic', topic, 'project', project, 'session', session)) from conflicts),
  'sessions', (select json_group_array(json_object('id', id, 'started', started_at, 'ended', ended_at)) from sessions
    where id in (select session from events union select session from conflicts)),
  'sync', (select json_object('lifecycle', lifecycle, 'failures', consecutive_failures) from sync_state where target_key = 'cloud')
)`;
}

/** engram timestamps are UTC without a zone, sometimes with up to nanoseconds. */
export const parseTime = (s) => (s ? Date.parse(`${s.replace(" ", "T").slice(0, 23).replace(/Z$/, "")}Z`) : NaN);

export function age(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

const line = (s) => (s ?? "").replaceAll("**", "").replace(/\s+/g, " ").trim();
const base = (path) => (path ? trim(path).split("/").pop() : "");

function describe(e) {
  if (e.entity === "prompt") return { kind: "prompt", label: "Prompt", title: `"${line(e.content)}"` };
  if (e.entity === "session") {
    return e.op === "end"
      ? { kind: "session", label: "Ended", title: line(e.summary) || "Session ended" }
      : { kind: "session", label: "Started", title: base(e.directory) ? `in ${base(e.directory)}` : "Session started" };
  }
  const label = { save: "Saved", update: "Updated", delete: "Deleted" }[e.op];
  const meta = e.op === "delete" ? [] : [e.type, e.topic, e.scope === "personal" ? "personal" : e.revision ? `rev ${e.revision}` : null].filter(Boolean);
  return { kind: "observation", label, title: line(e.title) || "(untitled)", meta, snippet: label === "Saved" ? line(e.content) : "" };
}

function syncState(sync) {
  if (!sync) return null;
  if (sync.failures > 0 || sync.lifecycle === "failing") return "failing";
  return sync.lifecycle === "degraded" ? "degraded" : "ok";
}

function sessionName(id) {
  if (!id) return "no session";
  if (id.startsWith("manual-save")) return "manual save";
  return `session ${id.replace(/^ses_/, "").slice(0, 4)}`;
}

export function buildModel(raw, now, all) {
  const events = raw.events.map((e) => ({ ...describe(e), id: `${e.entity}:${e.op}:${e.key}`, time: parseTime(e.at), session: e.session, project: e.project }));
  const conflicts = raw.conflicts.map((c) => ({
    id: c.key, kind: "conflict", label: "Conflict", title: line(c.title), old: line(c.old), topic: c.topic,
    relation: c.relation && c.relation !== "pending" ? c.relation : null, confidence: typeof c.confidence === "number" ? c.confidence : null,
    time: parseTime(c.at), session: c.session, project: c.project,
  }));
  const count = (label) => events.filter((e) => e.label === label).length;
  const counts = {
    Saved: count("Saved"), Updated: count("Updated"), Prompts: count("Prompt"),
    Sessions: new Set(events.map((e) => e.session).filter(Boolean)).size, Conflicts: conflicts.length,
  };

  const info = new Map(raw.sessions.map((s) => [s.id, s]));
  const grouped = new Map();
  // One project: conflicts are pinned above the counts. All projects: they sit in their session.
  for (const item of all ? [...events, ...conflicts] : events) {
    const key = `${item.project}\n${item.session}`;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push({ ...item, when: age(now - item.time) });
  }
  const sessions = [...grouped].map(([key, items]) => {
    items.sort((a, b) => b.time - a.time);
    const { session, project } = items[0], s = info.get(session);
    const latest = items[0].time, ended = parseTime(s?.ended), started = parseTime(s?.started);
    const live = Boolean(s) && !s.ended && now - latest <= 30 * MINUTE;
    const meta = ended ? `ended ${age(now - ended)} ago` : started ? `started ${age(now - started)} ago` : "";
    const bucket = live || now - latest <= 15 * MINUTE ? "Now" : now - latest <= 60 * MINUTE ? "Last hour" : "Earlier";
    // Pending conflicts always get a card; the newest other events fill what is left.
    let room = EVENTS_PER_SESSION - items.filter((i) => i.kind === "conflict").length;
    const cards = items.filter((i) => i.kind === "conflict" || room-- > 0);
    return { key, name: sessionName(session), meta, live, project, latest, bucket, events: cards, more: items.length - cards.length };
  }).sort((a, b) => b.latest - a.latest);

  const pending = (s) => s.events.some((e) => e.kind === "conflict");
  let room = SESSIONS - sessions.filter(pending).length;
  const shown = sessions.filter((s) => pending(s) || room-- > 0);
  const groups = ["Now", "Last hour", "Earlier"].map((label) => ({ label, sessions: shown.filter((s) => s.bucket === label) })).filter((g) => g.sessions.length);
  const last = Math.max(...events.map((e) => e.time));
  const projects = new Set(events.map((e) => e.project).filter(Boolean)).size;
  const note = all ? `${projects} ${projects === 1 ? "project" : "projects"} active today` : events.length ? `last change ${age(now - last)} ago` : "no changes today";
  return { counts, attention: all ? [] : conflicts, groups, hidden: sessions.length - shown.length, sync: syncState(raw.sync), note };
}

export function explain(message, db) {
  if (/unable to open database/i.test(message)) return `Can't open the engram database at ${db}.`;
  if (/no such (table|column)/i.test(message)) return "engram's database layout changed. This mod reads the engram 3.7 layout.";
  if (/database is (locked|busy)/i.test(message)) return "engram is busy, retrying.";
  return `Can't read engram: ${line(message).slice(0, 200)}`;
}

/** query(sql) resolves with sqlite3's stdout. */
export async function loadFeed(query, { all, folder, home, now }) {
  const project = all ? null : resolveProject(folder, home, JSON.parse(await query(DIRECTORIES_SQL)));
  if (!all && project === null) return { project: null, model: null };
  return { project, model: buildModel(JSON.parse(await query(feedSql(project, now))), now, all) };
}
