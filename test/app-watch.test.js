import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, NOW } from "../fixtures/app-engram.js";
import { sqliteArgs } from "../app/feed.js";
import { watch, WATCH_SQL } from "../app/watch.js";

const conflict = (key, extra = {}) => ({ key, relation: "pending", confidence: 0.82, at: "2026-12-04 11:59:00", title: "New", old: "Old", project: "alpha", ...extra });
const raw = (lifecycle, { conflicts = [], failures = 0, waiting = 0, error = null } = {}) => ({ conflicts, sync: { lifecycle, failures, waiting, error } });
const run = (...steps) => {
  let state = null, now = NOW;
  return steps.map((step) => {
    const out = watch(state, step, (now += 60_000));
    state = out.next;
    return out;
  });
};

test("the query reads pending conflicts and the unsent cloud mutations", () => {
  const dir = mkdtempSync(join(tmpdir(), "engram-watch-"));
  try {
    const out = JSON.parse(execFileSync("sqlite3", sqliteArgs(fixture(dir), WATCH_SQL), { encoding: "utf8" }));
    assert.deepEqual(out.conflicts.map((c) => [c.key, c.title, c.old, c.project]), [["r1", "Watch the WAL", "Token overflow", "alpha"]]);
    assert.deepEqual(out.sync, { lifecycle: "degraded", failures: 0, error: "projects are not enrolled", waiting: 2 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a conflict toasts once, when it appears; many at once are summed up", () => {
  const many = ["a", "b", "c", "d", "e", "f"].map((k) => conflict(k));
  const [first, same, added, again, burst] = run(
    raw("healthy", { conflicts: [conflict("a")] }), raw("healthy", { conflicts: [conflict("a")] }),
    raw("healthy", { conflicts: many.slice(0, 2) }), raw("healthy", { conflicts: many.slice(0, 2) }), raw("healthy", { conflicts: many }));
  assert.deepEqual([first.toasts, same.toasts, again.toasts], [[], [], []]);
  assert.deepEqual(added.toasts, [{ title: "Conflict in alpha", level: "error", body: "New\npossible conflict, confidence 0.82\nOld\nWaiting for judgment from your agent." }]);
  assert.deepEqual(burst.toasts.map((t) => t.title).slice(3), ["1 more new conflicts"]);
});

test("sync toasts only on a change of health; failing is sticky until it leaves", () => {
  const failing = raw("degraded", { failures: 2, waiting: 12, error: "401 Unauthorized" });
  const [, degraded, still, failed, ...rest] = run(
    raw("healthy"), raw("degraded", { waiting: 14 }), raw("degraded", { waiting: 15 }), failing);
  assert.equal(rest.length, 0);
  assert.deepEqual(degraded.toasts.map((t) => [t.title, t.level, t.body]), [["Sync degraded", "warning", "14 mutations behind the cloud. They sync on their own once the connection is back."]]);
  assert.deepEqual(still.toasts, []);
  assert.equal(failed.toasts[0].body, "12 mutations waiting. 401 Unauthorized Run engram cloud login to reconnect.");
  assert.equal(failed.toasts[0].sticky, true);

  const kept = { ...failed.next, sync: { ...failed.next.sync, toast: "t1" } };
  const busy = watch(kept, raw("running", { waiting: 12 }), NOW + 300_000);
  assert.deepEqual([busy.toasts, busy.retract], [[], null]); // mid-push is not a recovery
  const ok = watch(busy.next, raw("healthy"), NOW + 360_000);
  assert.equal(ok.retract, "t1");
  assert.deepEqual(ok.toasts.map((t) => [t.title, t.body]), [["Sync caught up", "Was 12 mutations behind for 4m. All changes are synced."]]);
});

test("the badge counts pending conflicts, plus one while sync is failing, and clears at zero", () => {
  const two = [conflict("a"), conflict("b")];
  assert.deepEqual(run(raw("healthy"), raw("degraded"), raw("healthy", { conflicts: two }), raw("degraded", { failures: 1, conflicts: two }), raw("healthy")).map((o) => o.badge),
    [null, null, "2", "3", null]);
  assert.equal(watch(null, { conflicts: [], sync: null }, NOW).badge, null);
});
