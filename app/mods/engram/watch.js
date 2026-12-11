// Pure toast and badge logic: one query over engram's database, then a diff against what was already announced.

import { age, parseTime, syncStatus } from "./feed.js";

const TOASTS = 3;
// "Stays until sync recovers": a day, retracted earlier on recovery.
const STICKY = 86_400_000;

export const WATCH_SQL = `select json_object(
  'conflicts', (select json_group_array(json_object('key', r.sync_id, 'relation', r.relation, 'confidence', r.confidence, 'at', r.created_at,
      'title', substr(s.title, 1, 100), 'old', substr(t.title, 1, 100), 'project', s.project))
    from memory_relations r
    join observations s on s.sync_id = r.source_id and s.deleted_at is null
    join observations t on t.sync_id = r.target_id and t.deleted_at is null
    where r.judgment_status = 'pending' and r.superseded_at is null),
  'sync', (select json_object('lifecycle', lifecycle, 'failures', consecutive_failures, 'error', substr(coalesce(nullif(last_error, ''), reason_message), 1, 300), 'message', coalesce(nullif(reason_message, ''), last_error),
      'waiting', (select count(*) from sync_mutations where target_key = 'cloud' and acked_at is null and disposition = 'pending'))
    from sync_state where target_key = 'cloud')
)`;

const line = (s) => (s ?? "").replaceAll("**", "").replace(/\s+/g, " ").trim();
const mutations = (n) => `${n} ${n === 1 ? "mutation" : "mutations"}`;

function conflictToast(c) {
  const relation = c.relation && c.relation !== "pending" ? c.relation : "possible conflict";
  const confidence = typeof c.confidence === "number" ? `, confidence ${c.confidence.toFixed(2)}` : "";
  // The shipped toast shows the first body line only; replacement toast mods may show all.
  return { title: `Conflict in ${c.project || "no project"}`, level: "error",
    body: `${line(c.title)}\n${relation}${confidence}\n${line(c.old)}\nWaiting for judgment from your agent.` };
}

function syncToast(state, sync, was, now) {
  if (state === "ok") {
    const behind = was.waiting ? `Was ${mutations(was.waiting)} behind for ${age(now - was.since)}.` : `Was ${was.state} for ${age(now - was.since)}.`;
    return { title: "Sync caught up", level: "success", body: sync.waiting ? behind : `${behind} All changes are synced.` };
  }
  const error = line(sync.error).slice(0, 160);
  if (state === "degraded") {
    return { title: "Sync degraded", level: "warning",
      body: `${mutations(sync.waiting)} behind the cloud. ${error || "They sync on their own once the connection is back."}` };
  }
  const login = /\b401\b|unauthori[sz]ed/i.test(error) ? "Run engram cloud login to reconnect." : "";
  return { title: "Sync failing", level: "error", timeout: STICKY, sticky: true,
    body: [`${mutations(sync.waiting)} waiting.`, error, login].filter(Boolean).join(" ") };
}

/** prev is what was already announced (null the first time: a silent baseline).
 *  Returns the next state to keep, the toasts to post and the badge text. */
export function watch(prev, raw, now) {
  const conflicts = [...raw.conflicts].sort((a, b) => parseTime(b.at) - parseTime(a.at));
  const seen = new Set(prev?.conflicts);
  const fresh = prev ? conflicts.filter((c) => !seen.has(c.key)) : [];
  const toasts = fresh.slice(0, TOASTS).map(conflictToast);
  if (fresh.length > TOASTS) toasts.push({ title: `${fresh.length - TOASTS} more new conflicts`, level: "error", body: "Waiting for judgment from your agent." });

  const was = prev?.sync ?? null;
  const status = syncStatus(raw.sync, raw.ignored);
  let state = status?.state ?? null;
  // A push in progress isn't a recovery: wait until engram settles.
  if (state === "ok" && was && was.state !== "ok" && ["pending", "running"].includes(raw.sync.lifecycle)) state = was.state;
  let sync = was;
  if (state) {
    const behind = state !== "ok";
    sync = { state, since: behind ? (was && was.state !== "ok" ? was.since : now) : null, waiting: behind ? status.waiting : 0 };
    // Only ignoring the blockers isn't a catch-up: those mutations are still pending.
    const ignoredOnly = state === "ok" && raw.sync.lifecycle === "degraded" && status.ignored > 0;
    if (was && was.state !== state && !ignoredOnly) toasts.push(syncToast(state, { ...raw.sync, waiting: status.waiting }, was, now));
  }
  const pending = conflicts.length + (sync?.state === "failing" ? 1 : 0);
  return { next: { conflicts: conflicts.map((c) => c.key), sync }, toasts, badge: pending ? String(pending) : null };
}
