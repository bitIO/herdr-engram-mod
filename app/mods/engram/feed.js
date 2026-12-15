// Pure feed logic: SQL over engram's database and rows -> view model. No herdr imports, so node can test it.

const DAY = 86_400_000, MINUTE = 60_000;
// shortcut: counts cover at most the newest EVENTS events of the last 24h; count in SQL if a day ever exceeds it.
const EVENTS = 2000, EVENTS_PER_SESSION = 3, SESSIONS = 30;
// shortcut: a filtered session lists at most this many cards; page or virtualize if one type ever needs more.
const FILTERED_PER_SESSION = 20;
// What each type of the counts row keeps in the feed. Deleted events belong to none.
const TYPES = {
  Saved: (i) => i.label === "Saved", Updated: (i) => i.label === "Updated", Prompts: (i) => i.label === "Prompt",
  Sessions: (i) => i.kind === "session", Conflicts: (i) => i.kind === "conflict",
};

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
      substr(title, 1, 200) as title, substr(content, 1, 200) as content, topic_key as topic, scope, ${op === "save" ? 1 : "revision_count"} as revision, null as summary, null as directory, pinned
    from observations where ${at} >= ${since} and ${where}${only("project")}`;
  const session = (op, at) => `select 'session', id, '${op}', project, ${at}, id, null, null, null, null, null, null, substr(summary, 1, 200), directory, null
    from sessions where ${at} >= ${since}${only("project")}`;
  return `with events as materialized (
  select * from (
    ${observation("save", "created_at", "deleted_at is null")}
    union all ${observation("update", "updated_at", "deleted_at is null and revision_count > 1")}
    union all ${observation("delete", "deleted_at", "1")}
    union all select 'prompt', sync_id, 'save', project, created_at, session_id, null, null, substr(content, 1, 200), null, null, null, null, null, null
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
    'type', type, 'title', title, 'content', content, 'topic', topic, 'scope', scope, 'revision', revision, 'summary', summary, 'directory', directory, 'pinned', pinned)) from events),
  'conflicts', (select json_group_array(json_object('key', key, 'relation', relation, 'confidence', confidence, 'at', at, 'title', title, 'old', old,
    'topic', topic, 'project', project, 'session', session)) from conflicts),
  'sessions', (select json_group_array(json_object('id', id, 'started', started_at, 'ended', ended_at)) from sessions
    where id in (select session from events union select session from conflicts)),
  'sync', (select json_object('lifecycle', lifecycle, 'failures', consecutive_failures, 'pushed', last_success_at,
    'message', coalesce(nullif(reason_message, ''), last_error)) from sync_state where target_key = 'cloud')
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
  const meta = e.op === "delete" ? [] : [e.type, e.topic, e.scope === "personal" ? "personal" : e.revision ? `rev ${e.revision}` : null, e.pinned ? "pinned" : null].filter(Boolean);
  return { kind: "observation", label, title: line(e.title) || "(untitled)", meta, snippet: label === "Saved" ? line(e.content) : "" };
}

/** The projects engram says block the sync ("not enrolled: name=count, ..."), or null when the wording isn't that. Names may hold spaces and dots. */
export function parseBlocked(message) {
  const m = /not enrolled: (.+?)(?:\. |$)/s.exec(message ?? "");
  const pairs = m?.[1].split(", ").map((p) => /^(.+)=(\d+)$/s.exec(p));
  return pairs?.every(Boolean) ? pairs.map((p) => ({ name: p[1], count: Number(p[2]) })) : null;
}

/** ignored: project names the user chose to ignore. Degraded only because of ignored projects counts as ok. */
export function syncStatus(sync, ignored = []) {
  if (!sync) return null;
  if (sync.failures > 0 || sync.lifecycle === "failing") return { state: "failing", waiting: sync.waiting, blocked: [], ignored: 0 };
  if (sync.lifecycle !== "degraded") return { state: "ok", waiting: sync.waiting, blocked: [], ignored: 0 };
  const found = parseBlocked(sync.message);
  if (!found?.length) return { state: "degraded", waiting: sync.waiting, blocked: [], ignored: 0 }; // unknown wording: today's behaviour
  const blocked = found.map((b) => ({ ...b, ignored: ignored.includes(b.name) }));
  const active = blocked.filter((b) => !b.ignored);
  return { state: active.length ? "degraded" : "ok", waiting: active.reduce((n, b) => n + b.count, 0), blocked, ignored: blocked.length - active.length };
}

export const syncState = (sync, ignored) => syncStatus(sync, ignored)?.state ?? null;

function sessionName(id) {
  if (!id) return "no session";
  if (id.startsWith("manual-save")) return "manual save";
  return `session ${id.replace(/^ses_/, "").slice(0, 4)}`;
}

/** type: a key of the counts, to list only that kind; counts, sync and note always cover everything. */
export function buildModel(raw, now, all, type = null) {
  const events = raw.events.map((e) => ({ ...describe(e), id: `${e.entity}:${e.op}:${e.key}`, entity: e.entity, key: e.key, time: parseTime(e.at), session: e.session, project: e.project }));
  const conflicts = raw.conflicts.map((c) => ({
    id: c.key, entity: "conflict", key: c.key, kind: "conflict", label: "Conflict", title: line(c.title), old: line(c.old), topic: c.topic,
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
  // Filtering by Conflicts also lists the ones behind the pinned card.
  const carded = all ? conflicts : type === "Conflicts" ? conflicts.slice(1) : [];
  for (const item of [...events, ...carded]) {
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
    const matched = type ? items.filter(TYPES[type]) : items;
    let room = (type ? FILTERED_PER_SESSION : EVENTS_PER_SESSION) - matched.filter((i) => i.kind === "conflict").length;
    const cards = matched.filter((i) => i.kind === "conflict" || room-- > 0);
    // Sessions lists every session the count includes, even one that neither started nor ended today.
    const listed = !type || cards.length > 0 || (type === "Sessions" && Boolean(session) && items.some((i) => i.kind !== "conflict"));
    return { key, id: session, name: sessionName(session), meta, live, project, latest, bucket, listed, events: cards, more: matched.length - cards.length };
  }).sort((a, b) => b.latest - a.latest);
  const listed = sessions.filter((s) => s.listed);

  const pending = (s) => s.events.some((e) => e.kind === "conflict");
  let room = SESSIONS - listed.filter(pending).length;
  const shown = listed.filter((s) => pending(s) || room-- > 0);
  const groups = ["Now", "Last hour", "Earlier"].map((label) => ({ label, sessions: shown.filter((s) => s.bucket === label) })).filter((g) => g.sessions.length);
  const last = Math.max(...events.map((e) => e.time));
  const projects = new Set(events.map((e) => e.project).filter(Boolean)).size;
  const note = all ? `${projects} ${projects === 1 ? "project" : "projects"} active today` : events.length ? `last change ${age(now - last)} ago` : "no changes today";
  const status = syncStatus(raw.sync, raw.ignored), sync = status?.state ?? null, pushed = parseTime(raw.sync?.pushed);
  const attention = all || (type && type !== "Conflicts") ? [] : conflicts;
  return { counts, attention, groups, hidden: listed.length - shown.length, sync, blocked: status?.blocked ?? [], ignored: status?.ignored ?? 0, pushed: pushed ? age(now - pushed) : null, live: sessions.filter((s) => s.live).length, note };
}

export function explain(message, db) {
  if (/unable to open database/i.test(message)) return `Can't open the engram database at ${db}.`;
  if (/no such (table|column)/i.test(message)) return "engram's database layout changed. This mod reads the engram 3.7 layout.";
  if (/database is (locked|busy)/i.test(message)) return "engram is busy, retrying.";
  return `Can't read engram: ${line(message).slice(0, 200)}`;
}

const observationJson = (alias) => `json_object('id', ${alias}.id, 'title', ${alias}.title, 'content', ${alias}.content, 'type', ${alias}.type, 'topic', ${alias}.topic_key,
  'project', ${alias}.project, 'scope', ${alias}.scope, 'created', ${alias}.created_at, 'updated', ${alias}.updated_at, 'deleted', ${alias}.deleted_at, 'revision', ${alias}.revision_count, 'pinned', ${alias}.pinned)`;

/** The full record behind one feed event, as one JSON object; no output if it is gone. */
export function detailSql(entity, key) {
  const where = quote(key);
  if (entity === "prompt") return `select json_object('id', id, 'content', content, 'project', project, 'session', session_id, 'created', created_at) from user_prompts where sync_id = ${where}`;
  if (entity === "session") return `select json_object('id', id, 'project', project, 'directory', directory, 'created', started_at, 'ended', ended_at, 'summary', summary) from sessions where id = ${where}`;
  if (entity === "conflict") return `select json_object('relation', r.relation, 'confidence', r.confidence, 'reason', r.reason, 'status', r.judgment_status, 'created', r.created_at,
    'new', ${observationJson("s")}, 'old', ${observationJson("t")})
    from memory_relations r join observations s on s.sync_id = r.source_id join observations t on t.sync_id = r.target_id where r.sync_id = ${where}`;
  return `select ${observationJson("o")} from observations o where o.sync_id = ${where}`;
}

/** The state the latest revision replaced. */
export const previousSql = (id) => `select json_object('title', title, 'content', content) from observation_versions where observation_id = ${Number(id)} order by version desc limit 1`;

// engram keeps no change note: show the retitle, else the first line the revision added.
function changed(now, before) {
  if (!before) return null;
  if (before.title && before.title !== now.title) return `Retitled from "${line(before.title)}"`;
  const old = new Set(String(before.content).split("\n").map(line));
  const added = String(now.content).split("\n").map(line).find((l) => l && !old.has(l));
  return added ? `Added: ${added.slice(0, 160)}` : null;
}

const utc = (s) => (s ? `${s.slice(0, 19).replace("T", " ")} UTC` : null);
// Memory text is untrusted: an image would make the app fetch its URL just by opening it.
export const markdown = (s) => String(s ?? "").replace(/!+\[/g, "[");

/** Record -> what the detail view draws. */
export function buildDetail(entity, r, before = null) {
  const rows = (list) => list.filter(([, value]) => value !== null && value !== undefined && value !== "");
  const project = (o) => o.project && (o.scope ? `${o.project}, ${o.scope} scope` : o.project);
  if (entity === "prompt") {
    return { ref: `Prompt #${r.id}`, title: "Prompt", body: markdown(r.content),
      rows: rows([["Project", r.project], ["Session", r.session], ["Saved", utc(r.created)]]) };
  }
  if (entity === "session") {
    return { ref: "Session", title: sessionName(r.id), body: markdown(r.summary) || "No summary.",
      rows: rows([["Project", r.project], ["Id", r.id], ["Folder", r.directory], ["Started", utc(r.created)], ["Ended", utc(r.ended)]]) };
  }
  if (entity === "conflict") {
    const side = (o) => `${markdown(o.content)}${o.deleted ? "\n\n_Deleted._" : ""}`;
    return { ref: `Observation #${r.new.id}`, title: line(r.new.title) || "(untitled)", body: side(r.new), pending: r.status === "pending",
      other: { label: `Old: #${r.old.id} ${line(r.old.title)}`, body: side(r.old) },
      rows: rows([["Relation", r.relation === "pending" ? "possible conflict" : r.relation], ["Confidence", typeof r.confidence === "number" ? r.confidence.toFixed(2) : null],
        ["Reason", line(r.reason)], ["Judgment", r.status], ["Topic", r.new.topic], ["Project", project(r.new)], ["Found", utc(r.created)]]) };
  }
  const change = r.revision > 1 ? changed(r, before) : null;
  return { ref: `Observation #${r.id}`, title: line(r.title) || "(untitled)", body: markdown(r.content),
    id: r.id, pinned: Boolean(r.pinned), deleted: Boolean(r.deleted),
    rows: rows([["Type", r.type], ["Pinned", r.pinned ? "yes" : null], ["Topic", r.topic], ["Project", project(r)], ["Saved", utc(r.updated)], ["Created", utc(r.created)], ["Deleted", utc(r.deleted)], ["Revision", String(r.revision)]]),
    revision: change && { label: `Rev ${r.revision - 1} → ${r.revision}`, text: change } };
}

/** Null when the record no longer exists. */
export async function loadDetail(query, { entity, key }) {
  const out = (await query(detailSql(entity, key))).trim();
  if (!out) return null;
  const record = JSON.parse(out);
  let before = null;
  if (entity === "observation" && record.revision > 1) {
    // History is a bonus: without it the memory is still readable.
    try { before = JSON.parse((await query(previousSql(record.id))).trim() || "null"); } catch {}
  }
  return buildDetail(entity, record, before);
}

/** query(sql) resolves with sqlite3's stdout. filtered(type) is the model with only that kind listed, from the same read. */
export async function loadFeed(query, { all, folder, home, now, ignored = [] }) {
  const project = all ? null : resolveProject(folder, home, JSON.parse(await query(DIRECTORIES_SQL)));
  if (!all && project === null) return { project: null, model: null };
  const raw = { ...JSON.parse(await query(feedSql(project, now))), ignored };
  return { project, model: buildModel(raw, now, all), filtered: (type) => buildModel(raw, now, all, type) };
}

/** True when a read moved the panel from one project to another: not the first read, not a scope switch, not a refresh of the same project. */
export const projectSwitched = (prev, next) => Boolean(prev && next && !prev.all && !next.all && prev.project && next.project && prev.project !== next.project);

/** Every live memory of one project, newest first, as one JSON array (read-only, like the feed). */
export const projectSql = (project) =>
  `select coalesce(json_group_array(json_object('id', id, 'type', type, 'title', title, 'content', content)), '[]')
  from (select id, type, title, content from observations where project = ${quote(project)} and deleted_at is null order by updated_at desc, id desc)`;

/** Rows -> the type chips (with counts, always for every type) and the sections of the chosen type (null: all), in first-seen order. */
export function buildProject(rows, type = null) {
  const kinds = [...new Set(rows.map((r) => r.type || "other"))];
  const of = (k) => rows.filter((r) => (r.type || "other") === k);
  if (!kinds.includes(type)) type = null; // its last memory was edited away or deleted: show all
  return { types: kinds.map((k) => ({ type: k, count: of(k).length })), groups: kinds.filter((k) => !type || k === type).map((k) => ({ type: k, items: of(k) })) };
}

export const loadProject = async (query, project) => JSON.parse((await query(projectSql(project))).trim() || "[]");
