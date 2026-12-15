// Ignoring the projects that block engram's cloud sync, in the CLI and the app mod. engram's data is never written.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { parseBlocked, readIgnored, readStatus, syncStatus, toggleIgnored } from "../src/engram.ts";
import { render, token } from "../src/render.ts";
import * as app from "../../app/mods/engram/feed.js";
import { toggleIgnored as appToggle, readIgnored as appRead, ignoreFile } from "../../app/mods/engram/ignore.js";
import { watch } from "../../app/mods/engram/watch.js";
import { fixture } from "./fixture.ts";

const MESSAGE = "pending cloud sync mutations are blocked because project(s) are not enrolled: .claude=3, admin panel design=3, aie-cli=301, v2.1 beta=8. Run `engram cloud enroll <project>` for each intended project or review enrollment.";
const BLOCKED = [{ name: ".claude", count: 3 }, { name: "admin panel design", count: 3 }, { name: "aie-cli", count: 301 }, { name: "v2.1 beta", count: 8 }];
const EVERY = BLOCKED.map((b) => b.name);

test("blocked projects are read from the message, names with spaces and dots included, in the CLI and the app", () => {
  assert.deepEqual(parseBlocked(MESSAGE), BLOCKED);
  assert.deepEqual(app.parseBlocked(MESSAGE), BLOCKED);
  for (const other of ["sync is degraded", "not enrolled: nothing", "", null]) {
    assert.equal(parseBlocked(other), null);
    assert.equal(app.parseBlocked(other), null);
  }
});

test("CLI: ignoring every blocked project makes sync ok with the ignored count; a new project brings degraded back", async () => {
  const f = fixture();
  f.sync("degraded", 0, 316, MESSAGE);
  const read = async (ignored: string[]) => (await readStatus(f.db, [], undefined, ignored)).sync!;
  assert.deepEqual(await read([]), { state: "degraded", waiting: 315, blocked: BLOCKED.map((b) => ({ ...b, ignored: false })), ignored: 0 });
  const some = await read([".claude", "aie-cli"]);
  assert.deepEqual([some.state, some.waiting, some.ignored], ["degraded", 11, 2]);
  const all = await read(EVERY);
  assert.deepEqual([all.state, all.waiting, all.ignored, all.blocked.length], ["ok", 0, 4, 4]);
  assert.match(token({ saved: 1, live: 0, conflict: null }, all), /sync ok \(4 ignored\)/);
  f.sync("degraded", 0, 316, MESSAGE.replace("v2.1 beta=8", "v2.1 beta=8, fresh=2"));
  assert.equal((await read(EVERY)).state, "degraded");
});

test("CLI: other causes behave as before, whatever is ignored", async () => {
  const f = fixture();
  f.sync("degraded", 0, 5, "cloud is unreachable");
  assert.deepEqual((await readStatus(f.db, [], undefined, EVERY)).sync, { state: "degraded", waiting: 5, blocked: [], ignored: 0 });
  f.sync("degraded", 2, 5, MESSAGE);
  assert.equal((await readStatus(f.db, [], undefined, EVERY)).sync!.state, "failing");
});

test("the shared list is a JSON file the CLI and the app both read and write, and engram's database stays untouched", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ignore-"));
  const file = join(dir, "nested", "ignored-projects.json");
  assert.deepEqual(readIgnored(file), []);
  assert.deepEqual(toggleIgnored("admin panel design", file), ["admin panel design"]);
  assert.deepEqual(readIgnored(file), ["admin panel design"]);
  assert.deepEqual(toggleIgnored("admin panel design", file), []);
  // The app side writes through exec and reads through readTextFile: the same file.
  const exec = async (cmd: string, args: string[]) => (execFileSync(cmd, args), { code: 0, stdout: "", stderr: "" });
  const readTextFile = async (path: string) => { try { return readFileSync(path, "utf8"); } catch { return null; } };
  assert.equal(ignoreFile("/h"), "/h/.config/herdr-engram/ignored-projects.json");
  assert.deepEqual(await appToggle(exec, readTextFile, dir, ".claude"), [".claude"]);
  const shared = join(dir, ".config", "herdr-engram", "ignored-projects.json");
  assert.deepEqual(readIgnored(shared), [".claude"]);
  toggleIgnored("v2.1 beta", shared);
  assert.deepEqual(await appRead(readTextFile, dir), [".claude", "v2.1 beta"]);
  const f = fixture();
  f.sync("degraded", 0, 1, MESSAGE);
  const before = readFileSync(f.db);
  await readStatus(f.db, [], undefined, [".claude"]);
  assert.deepEqual(readFileSync(f.db), before);
});

test("app: no Sync degraded toast while every blocked project is ignored; a new one brings it back; failing is unchanged", () => {
  const sync = (message: string, extra = {}) => ({ lifecycle: "degraded", failures: 0, error: message.slice(0, 300), message, waiting: 316, ...extra });
  const base = watch(null, { conflicts: [], sync: sync(MESSAGE), ignored: EVERY }, 1000);
  assert.equal(base.next.sync.state, "ok");
  const quiet = watch(base.next, { conflicts: [], sync: sync(MESSAGE), ignored: EVERY }, 2000);
  assert.deepEqual(quiet.toasts, []);
  const fresh = watch(quiet.next, { conflicts: [], sync: sync(MESSAGE.replace("v2.1 beta=8", "v2.1 beta=8, fresh=2")), ignored: EVERY }, 3000);
  assert.deepEqual(fresh.toasts.map((t) => t.title), ["Sync degraded"]);
  assert.match(fresh.toasts[0].body, /2 mutations/);
  const failing = watch(quiet.next, { conflicts: [], sync: sync(MESSAGE, { failures: 1 }), ignored: EVERY }, 4000);
  assert.deepEqual(failing.toasts.map((t) => t.title), ["Sync failing"]);
  // Ignoring every blocker is not a catch-up: mutations are still pending, so no toast.
  const open = watch(null, { conflicts: [], sync: sync(MESSAGE), ignored: [] }, 1).next;
  assert.deepEqual(watch(open, { conflicts: [], sync: sync(MESSAGE), ignored: EVERY }, 2).toasts, []);
  // Nothing ignored: today's toast.
  const healthy = watch(null, { conflicts: [], sync: { ...sync(MESSAGE), lifecycle: "healthy" }, ignored: [] }, 1).next;
  assert.deepEqual(watch(healthy, { conflicts: [], sync: sync(MESSAGE), ignored: [] }, 2).toasts.map((t) => t.title), ["Sync degraded"]);
});

test("app: the status lists the blocked projects with their count and how many are ignored", () => {
  const status = app.syncStatus({ lifecycle: "degraded", failures: 0, message: MESSAGE, waiting: 1 }, [".claude"]);
  assert.equal(status!.ignored, 1);
  assert.deepEqual(status!.blocked[0], { name: ".claude", count: 3, ignored: true });
  assert.equal(app.syncState({ lifecycle: "degraded", failures: 0, message: "weird", waiting: 1 }, [".claude"]), "degraded");
  assert.equal(app.syncState(null), null);
});

test("the blocked-projects screen lists each project with its count and the feed footer points to it", () => {
  const sync = syncStatus({ lifecycle: "degraded", failures: 0, waiting: 316, message: MESSAGE }, [".claude"]);
  const base = { snapshot: { project: "p", savedToday: 1, events: [], conflict: null }, error: null, selected: null, width: 80, height: 20, now: 0, sync };
  const out = render({ ...base, manage: { index: 0 } }).map(strip).join("\n");
  for (const b of BLOCKED) assert.match(out, new RegExp(`${b.name.replace(/\./g, "\\.")}\\s+${b.count}\\s+ignore`));
  assert.match(out, /\.claude\s+3\s+ignored/);
  assert.equal(out.match(/ignore /g)?.length, 3);
  assert.match(out, /enter\s+ignore\/restore/);
  assert.match(render(base).map(strip).join("\n"), /s\s+sync degraded/);
});
