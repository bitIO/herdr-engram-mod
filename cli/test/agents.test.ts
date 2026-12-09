import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { createAgents } from "../src/agents.ts";
import type { Detail, FeedEvent } from "../src/engram.ts";
import { render, type View } from "../src/render.ts";

// A fake `hc`: serves ls.json / pid-<t> files from its dir and logs every call.
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "agents-"));
  const hc = join(dir, "hc");
  writeFileSync(hc, `#!/bin/sh\necho "$@" >> "${dir}/calls"\nd="${dir}"\nif [ "$1" = ls ]; then cat "$d/ls.json"; elif [ "$1" = get ]; then echo "{\\"foreground\\":{\\"pid\\":$(cat "$d/pid-$2")}}"; else exit 9; fi\n`);
  chmodSync(hc, 0o755);
  const ls = (terminals: object[]) => writeFileSync(join(dir, "ls.json"), JSON.stringify({ terminals }));
  const pid = (t: string, p: number) => writeFileSync(join(dir, `pid-${t}`), String(p));
  const session = (p: number, sessionId: string) => writeFileSync(join(dir, `${p}.json`), JSON.stringify({ pid: p, sessionId }));
  const calls = () => readFileSync(join(dir, "calls"), "utf8").trim().split("\n");
  return { dir, hc, ls, pid, session, calls, agents: createAgents({ hc, sessionsDir: dir }) };
}

test("maps a claude-code terminal's session to its name, else where; ignores other agents", async () => {
  const s = setup();
  s.ls([
    { address: "t1", agent: "claude-code", name: "story-41", where: "Mis cosas / 3" },
    { address: "t2", agent: "claude-code", where: "ADI / 1" },
    { address: "t3", agent: "zsh", where: "ADI / 2" },
  ]);
  s.pid("t1", 100); s.pid("t2", 200); s.pid("t3", 300);
  s.session(100, "sess-a"); s.session(200, "sess-b"); s.session(300, "sess-z");
  await s.agents.refresh();
  assert.deepEqual(s.agents.byId.get("sess-a"), { label: "story-41", agent: "claude-code", seen: s.agents.byId.get("sess-a")!.seen } as never);
  assert.equal(s.agents.byId.get("sess-b")?.label, "ADI / 1");
  assert.equal(s.agents.byId.has("sess-z"), false, "no guess for non-Claude agents");
  assert.equal(s.agents.byId.has("sess-unknown"), false);
});

test("caches hc get per terminal, refreshes on list change, follows /clear and remembers old sessions", async () => {
  const s = setup();
  s.ls([{ address: "t1", agent: "claude-code", where: "W / 1" }]);
  s.pid("t1", 100); s.session(100, "old");
  await s.agents.refresh(); await s.agents.refresh();
  assert.equal(s.calls().filter((c) => c.startsWith("get")).length, 1, "hc get cached");
  assert.ok(s.calls().every((c) => c.startsWith("ls") || c.startsWith("get")), "only read commands");
  s.session(100, "new"); // /clear
  await s.agents.refresh();
  assert.equal(s.agents.byId.get("new")?.label, "W / 1");
  assert.equal(s.agents.byId.get("old")?.label, "W / 1", "last known terminal kept");
  s.ls([{ address: "t1", agent: "claude-code", name: "renamed", where: "W / 1" }]);
  await s.agents.refresh();
  assert.equal(s.calls().filter((c) => c.startsWith("get")).length, 2, "list change refreshes the cache");
  assert.equal(s.agents.byId.get("new")?.label, "renamed");
  await s.agents.refresh(Date.now() + 25 * 3600_000 * 0); // same instant: nothing expires
  s.ls([]);
  await s.agents.refresh(Date.now() + 25 * 3600_000);
  assert.equal(s.agents.byId.size, 0, "mappings older than a day are dropped");
});

test("a failing or missing hc keeps the last mapping and does not throw", async () => {
  const s = setup();
  s.ls([{ address: "t1", agent: "claude-code", where: "W / 1" }]);
  s.pid("t1", 1); s.session(1, "x");
  await s.agents.refresh();
  writeFileSync(join(s.dir, "ls.json"), "not json");
  await s.agents.refresh();
  assert.equal(s.agents.byId.get("x")?.label, "W / 1");
  await createAgents({ hc: join(s.dir, "nope"), sessionsDir: s.dir }).refresh();
});

const now = Date.UTC(2026, 11, 4, 15);
const ev = (sessionId: string): FeedEvent => ({
  id: "1", kind: "saved", project: "p", at: now - 1000, title: "T", type: "decision", topic: "", revision: 1, snippet: "", sessionId,
  sessionStarted: now - 60_000, sessionEnded: null, pinned: false,
});
const agents = new Map([["4f2a9999", { label: "Mis cosas / 3", agent: "claude-code" }]]);
const text = (v: View) => render(v).map(strip).join("\n");

test("session header and detail show the agent; unknown sessions keep today's header", () => {
  const snapshot = { project: "p", savedToday: 1, events: [ev("4f2a9999"), { ...ev("zzzz0000"), id: "2" }], conflict: null };
  const out = text({ snapshot, error: null, selected: null, width: 80, height: 30, now, agents });
  assert.match(out, /┌ session 4f2a  Mis cosas \/ 3 · claude-code  live/);
  assert.match(out, /┌ session zzzz  live/);
  const detail = { id: "o:1", kind: "saved", at: now, created: now, recordId: "1", title: "T", type: "decision", topic: "", scope: "project", project: "p", revision: 1, sessionId: "4f2a9999", directory: "", body: "b", previous: null, pinned: false, judgment: null } as Detail;
  const open = { detail, scroll: 0 };
  assert.match(text({ snapshot, error: null, selected: null, width: 80, height: 30, now, agents, open }), /agent +Mis cosas \/ 3 · claude-code/);
  assert.doesNotMatch(text({ snapshot, error: null, selected: null, width: 80, height: 30, now, open }), /agent/);
});
