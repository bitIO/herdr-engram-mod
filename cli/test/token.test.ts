import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readStatus } from "../src/engram.ts";
import { token } from "../src/render.ts";
import { fixture } from "./fixture.ts";

const root = join(import.meta.dirname, "..");
const MIN = 60_000;
const calm = { saved: 9, live: 2, conflict: null };
const conflict = { total: 1, title: "Watch the WAL file, don't poll", oldTitle: "Poll engram.db every 2s" };

test("token strings are those of the mockup", () => {
  assert.equal(token(calm, { state: "ok", waiting: 0, blocked: [], ignored: 0 }), "engram ● 9 saved/1h  ▸ 2 live  sync ok");
  assert.equal(token({ ...calm, live: 0 }, null), "engram ● 9 saved/1h");
  assert.equal(token(calm, { state: "degraded", waiting: 14 }), "engram sync degraded: 14 behind  ● 9 saved/1h  ▸ 2 live");
  assert.equal(token(calm, { state: "failing", waiting: 12 }), "engram sync failing: 12 waiting  ● 9 saved/1h  ▸ 2 live");
  const pending = token({ ...calm, conflict }, { state: "ok", waiting: 0, blocked: [], ignored: 0 });
  assert.equal(pending, "engram ◆ 1 conflict: “Watch the WAL file, don't poll” vs “Poll engram.db every…”");
  assert.equal(pending.length, 80);
});

test("token stays within 80 characters, keeps sync trouble next to a conflict and drops control characters", () => {
  const long = { total: 12, title: "**N**\x1b[31m" + "n".repeat(200), oldTitle: "漢".repeat(100) };
  const value = token({ ...calm, conflict: long }, { state: "failing", waiting: 12345 });
  assert.ok([...value].length <= 80, value);
  assert.match(value, /^engram ◆ 12 conflicts: “N\[31mn+…” vs “漢+…”  sync failing: 12345 waiting$/);
});

test("status counts each workspace's project: saves in the last hour, live sessions, newest pending conflict, sync", async () => {
  const f = fixture();
  f.session("live", "app", "/w/app", 2 * 60 * MIN);
  f.session("idle", "app", "/w/app", 2 * 60 * MIN);
  f.session("done", "app", "/w/app", 5 * MIN, 1 * MIN);
  f.session("other", "other", "/w/other", 5 * MIN);
  f.observation({ project: "app", session: "live", title: "Old", createdAgo: 90 * MIN });
  f.observation({ project: "app", session: "live", title: "New", createdAgo: 10 * MIN });
  f.observation({ project: "app", session: "done", title: "Newer", createdAgo: 2 * MIN });
  f.observation({ project: "app", session: "done", title: "Gone", createdAgo: 2 * MIN, deletedAgo: MIN });
  f.relation("New", "Old", { createdAgo: 9 * MIN });
  f.relation("Newer", "Old", { createdAgo: MIN });
  f.relation("New", "Newer", { status: "judged" });
  assert.equal((await readStatus(f.db, ["/w/app"])).sync, null);
  f.sync("degraded", 0, 3);
  const { activity, sync } = await readStatus(f.db, ["/w/app/sub", "/w/other", "/nowhere"]);
  assert.deepEqual(activity.map((a) => a && [a.saved, a.live, a.conflict?.total ?? 0]), [[2, 1, 2], [0, 1, 0], null]);
  assert.equal(activity[0]!.conflict!.title, "Newer");
  assert.deepEqual(sync, { state: "degraded", waiting: 3, blocked: [], ignored: 0 });
  f.sync("healthy", 2, 1);
  assert.deepEqual((await readStatus(f.db, [])).sync, { state: "failing", waiting: 1, blocked: [], ignored: 0 });
  f.sync("pending");
  assert.deepEqual((await readStatus(f.db, [])).sync, { state: "ok", waiting: 0, blocked: [], ignored: 0 });
});

test("a workspace's token follows its focused pane when that is in a project, else its first pane in one", async () => {
  const f = fixture();
  f.session("a", "app", "/w/app", 5 * MIN);
  f.session("o", "other", "/w/other", 5 * MIN);
  f.observation({ project: "other", session: "o", title: "Other", createdAgo: MIN });
  const pick = async (panes: { cwd: string; focused?: boolean }[]) => {
    const sorted = [...panes].sort((a, b) => Number(!!b.focused) - Number(!!a.focused));
    return (await readStatus(f.db, sorted.map((p) => p.cwd))).activity.find(Boolean)!.saved;
  };
  assert.equal(await pick([{ cwd: "/w/app" }, { cwd: "/w/other", focused: true }]), 1);
  assert.equal(await pick([{ cwd: "/w/app" }, { cwd: "/nowhere", focused: true }]), 0);
});

function fakeHerdr() {
  const f = fixture();
  f.session("aaaa", "app", "/w/app");
  f.session("oooo", "other", "/w/other");
  f.observation({ project: "other", session: "oooo", title: "Other one" });
  f.observation({ project: "other", session: "oooo", title: "Other two" });
  const log = join(f.dir, "calls");
  const gone = join(f.dir, "gone");
  const bin = join(f.dir, "herdr");
  const panes = JSON.stringify({ result: { panes: [
    { workspace_id: "w1", cwd: root }, { workspace_id: "w1", cwd: "/w/app" }, { workspace_id: "w1", cwd: "/w/app" },
    { workspace_id: "w3", cwd: "/w/app" }, { workspace_id: "w3", cwd: "/w/other", focused: true },
    { workspace_id: "w2", cwd: "/nowhere" },
  ] } });
  writeFileSync(bin, `#!/bin/sh
echo "$@" >> "${log}"
case "$1 $2" in
  "plugin list") echo '{"result":{"plugins":[{"enabled":true}]}}' ;;
  "pane list") [ -e "${gone}" ] && exit 1; echo '${panes}' ;;
esac
`);
  chmodSync(bin, 0o755);
  const env = { ...process.env, ENGRAM_DATA_DIR: f.dir, HERDR_BIN_PATH: bin, HERDR_PLUGIN_STATE_DIR: f.dir,
    HERDR_PLUGIN_ID: "herdr-engram", HERDR_SOCKET_PATH: "/tmp/h.sock", ENGRAM_TOKEN_POLL_MS: "100" };
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  return { ...f, env, calls, gone, lock: join(f.dir, "token-_tmp_h_sock.pid") };
}

test("poller reports the token per workspace, follows changes, runs once and exits with the server", { timeout: 20_000 }, async (t) => {
  const f = fakeHerdr();
  const child = spawn(process.execPath, ["src/token.ts"], { cwd: root, env: f.env });
  t.after(() => child.kill());
  const exit = new Promise((resolve) => child.on("exit", resolve));
  const until = async (needle: string) => {
    while (!f.calls().includes(needle)) await new Promise((r) => setTimeout(r, 25));
  };
  await until("workspace report-metadata w1 --source herdr-engram --token engram=engram ● 0 saved/1h  ▸ 1 live --ttl-ms 5000");
  // A second hook leaves the running poller alone.
  assert.equal(spawnSync(process.execPath, ["src/token.ts"], { cwd: root, env: f.env, timeout: 5000 }).status, 0);
  assert.equal(readFileSync(f.lock, "utf8"), String(child.pid));
  f.observation({ project: "app", session: "aaaa", title: "Saved live" });
  await until("engram ● 1 saved/1h");
  assert.ok(!f.calls().includes("report-metadata w2"));
  assert.match(f.calls(), /report-metadata w3 .*engram ● 2 saved\/1h/); // the focused pane's project, not the first pane's
  writeFileSync(f.gone, "");
  assert.equal(await exit, 0);
  assert.ok(!existsSync(f.lock));
});

test("poller stops once the plugin is disabled", () => {
  const f = fakeHerdr();
  writeFileSync(f.env.HERDR_BIN_PATH, `#!/bin/sh\necho '{"result":{"plugins":[]}}'\n`);
  assert.equal(spawnSync(process.execPath, ["src/token.ts"], { cwd: root, env: f.env, timeout: 5000 }).status, 0);
  assert.ok(!existsSync(f.lock));
});
