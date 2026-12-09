import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentTracker, agentText } from "../app/mods/engram/agents.js";

const home = mkdtempSync(join(tmpdir(), "engram-agents-"));
mkdirSync(join(home, ".claude/sessions"), { recursive: true });
process.on("exit", () => rmSync(home, { recursive: true, force: true }));
const session = (pid, sessionId) => writeFileSync(join(home, `.claude/sessions/${pid}.json`), JSON.stringify({ pid, sessionId }));
const readTextFile = async (p) => (existsSync(p) ? readFileSync(p, "utf8") : null);

/** A fake hc: `terminals` is what `hc ls` lists, `pids` what `hc get` reports. */
function fakeHc(terminals, pids) {
  const calls = [];
  const exec = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd !== "hc") throw new Error("only hc");
    if (args[0] === "ls") return { code: 0, stdout: JSON.stringify({ terminals }), stderr: "" };
    if (args[0] === "get") return { code: 0, stdout: JSON.stringify({ foreground: { pid: pids[args[1]] } }), stderr: "" };
    return { code: 2, stdout: "", stderr: "bad" };
  };
  return { exec, calls };
}
const T = (address, extra = {}) => ({ address, agent: "claude-code", state: "live", where: `Mis cosas / ${address}`, ...extra });

test("maps a session to its terminal: name if set, else where, plus the agent", async () => {
  session(11, "sess-a"); session(12, "sess-b");
  const hc = fakeHc([T("t1", { name: "story-40" }), T("t2")], { t1: 11, t2: 12 });
  const tracker = agentTracker(hc.exec, readTextFile, home);
  await tracker.update(1000);
  assert.equal(agentText(tracker.get("sess-a")), "story-40 · claude-code");
  assert.equal(agentText(tracker.get("sess-b")), "Mis cosas / t2 · claude-code");
  assert.equal(tracker.get("other"), null);
});

test("non-Claude agents and finished terminals are not attributed (no guess by folder)", async () => {
  session(21, "sess-z");
  const hc = fakeHc([T("t1", { agent: "zsh" }), T("t2", { state: "finished" })], { t1: 21, t2: 21 });
  const tracker = agentTracker(hc.exec, readTextFile, home);
  await tracker.update(1000);
  assert.equal(tracker.get("sess-z"), null);
  assert.ok(!hc.calls.some((c) => c[1] === "get"));
});

test("hc get is cached per terminal; the session file is re-read, so /clear is followed and the old session is remembered", async () => {
  session(31, "before");
  const hc = fakeHc([T("t1")], { t1: 31 });
  const tracker = agentTracker(hc.exec, readTextFile, home);
  await tracker.update(1000);
  await tracker.update(2000);
  assert.equal(hc.calls.filter((c) => c[1] === "get").length, 1);
  session(31, "after");
  await tracker.update(3000);
  assert.equal(hc.calls.filter((c) => c[1] === "get").length, 1);
  assert.ok(tracker.get("after"));
  assert.ok(tracker.get("before")); // last known terminal
});

test("a renamed terminal or a restarted claude refreshes; a closed terminal keeps its sessions for the day only", async () => {
  session(41, "s41"); session(42, "s42");
  const terminals = [T("t1")], pids = { t1: 41 };
  const hc = fakeHc(terminals, pids);
  const tracker = agentTracker(hc.exec, readTextFile, home);
  await tracker.update(0);
  terminals[0] = T("t1", { name: "renamed" });
  await tracker.update(1000);
  assert.equal(tracker.get("s41").label, "renamed");
  pids.t1 = 42; rmSync(join(home, ".claude/sessions/41.json"));
  await tracker.update(2000);
  assert.ok(tracker.get("s42"));
  terminals.length = 0;
  await tracker.update(3000);
  assert.ok(tracker.get("s42"));
  await tracker.update(90_000_000);
  assert.equal(tracker.get("s42"), null);
});

test("a missing hc or a broken session file leaves the feed unattributed instead of failing", async () => {
  const broken = agentTracker(async () => ({ code: 1, stdout: "", stderr: "nope" }), readTextFile, home);
  await broken.update(0);
  writeFileSync(join(home, ".claude/sessions/51.json"), "{not json");
  const hc = fakeHc([T("t1")], { t1: 51 });
  const tracker = agentTracker(hc.exec, readTextFile, home);
  await tracker.update(0);
  assert.equal(tracker.snapshot(), "[]");
});
