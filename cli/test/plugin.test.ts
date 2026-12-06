import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { fixture } from "./fixture.ts";

const root = join(import.meta.dirname, "..");

test("pane process shows a change saved while it runs, and q closes it", { timeout: 20_000 }, async (t) => {
  const f = fixture();
  f.session("aaaa", "app", "/w/app");
  const child = spawn(process.execPath, ["src/pane.ts"], {
    cwd: root, env: { ...process.env, ENGRAM_DATA_DIR: f.dir, HERDR_PLUGIN_CONTEXT_JSON: '{"workspace_cwd":"/w/app"}', ENGRAM_FEED_CWD: "" },
  });
  t.after(() => child.kill());
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  const until = (needle: string) => new Promise<void>((resolve) => {
    const timer = setInterval(() => strip(out).includes(needle) && (clearInterval(timer), resolve()), 50);
    t.after(() => clearInterval(timer));
  });
  await until("▸ started");
  f.observation({ project: "app", session: "aaaa", title: "Saved live" });
  await until("Saved live");
  f.prompt("app", "aaaa", "typed live");
  await until('"typed live"');
  // Keys, one chunk each: open the newest event, step to the next one and back, then return to the feed.
  const press = async (key: string, needle: string) => {
    out = "";
    child.stdin.write(key);
    await until(needle);
  };
  f.observation({ project: "app", session: "aaaa", title: "Opened", content: "the full memory body", createdAgo: -2000 });
  await until("Opened");
  await press("\r", "the full memory body");
  await press("]", "typed live");
  await until("prompt #1");
  await press("[", "the full memory body");
  await press("\x1b", "enter  open");
  // a switches to all projects and back.
  f.session("bbbb", "elsewhere", "/w/elsewhere");
  f.observation({ project: "elsewhere", session: "bbbb", title: "Foreign memory", createdAgo: -3000 });
  await press("a", "Foreign memory");
  await until("a  this project");
  await press("a", "grouped by session");
  assert.ok(!out.includes("Foreign memory"));
  child.stdin.write("q");
  assert.equal(await new Promise((resolve) => child.on("exit", resolve)), 0);
});

test("toggle action opens the feed for the workspace, then closes it", () => {
  const { dir } = fixture();
  const log = join(dir, "calls");
  const fake = join(dir, "herdr");
  writeFileSync(fake, `#!/bin/sh\necho "$@" >> "${log}"\necho '{"result":{"plugin_pane":{"pane":{"pane_id":"w1:p7"}}}}'\n`);
  chmodSync(fake, 0o755);
  const toggle = () => spawnSync(process.execPath, ["src/toggle.ts"], {
    cwd: root, encoding: "utf8",
    env: { ...process.env, HERDR_BIN_PATH: fake, HERDR_PLUGIN_STATE_DIR: dir, HERDR_PLUGIN_ID: "herdr-engram",
      HERDR_PLUGIN_CONTEXT_JSON: '{"workspace_id":"w1","workspace_cwd":"/w/app","focused_pane_id":"w1:p1"}' },
  });
  for (let i = 0; i < 3; i++) assert.equal(toggle().status, 0);
  const calls = readFileSync(log, "utf8").trim().split("\n");
  assert.match(calls[0], /^plugin pane open --plugin herdr-engram --entrypoint feed .*--target-pane w1:p1 --env ENGRAM_FEED_CWD=\/w\/app$/);
  assert.equal(calls[1], "plugin pane close w1:p7");
  assert.match(calls[2], /^plugin pane open/);
});

test("manifest entrypoints exist", () => {
  const manifest = readFileSync(join(root, "herdr-plugin.toml"), "utf8");
  const scripts = [...manifest.matchAll(/command = \["node", "([^"]+)"\]/g)].map((m) => m[1]);
  assert.deepEqual(scripts, ["src/token.ts", "src/token.ts", "src/toggle.ts", "src/pane.ts"]);
  for (const script of scripts) assert.equal(spawnSync(process.execPath, ["--check", script], { cwd: root }).status, 0);
});

test("pane follows the focused pane's folder, falling back to the workspace's project", { timeout: 20_000 }, async (t) => {
  const f = fixture();
  f.session("aaaa", "app", "/w/app");
  f.session("bbbb", "other", "/w/other");
  f.observation({ project: "app", session: "aaaa", title: "App memory" });
  f.observation({ project: "other", session: "bbbb", title: "Other memory" });
  const panes = join(f.dir, "panes.json");
  const list = (focused: string | null, own = true) => writeFileSync(panes, JSON.stringify({ result: { panes: [
    { cwd: "/w/app", focused: focused === "/w/app" }, { cwd: "/w/other", focused: focused === "/w/other" },
    { cwd: "/nowhere", focused: focused === "/nowhere" }, { cwd: own ? root : "/w/app", focused: focused === null },
  ] } }));
  list("/w/other");
  const fake = join(f.dir, "herdr");
  writeFileSync(fake, `#!/bin/sh\n[ "$1 $2 $3" = "pane list --workspace" ] && cat "${panes}"\n`);
  chmodSync(fake, 0o755);
  const child = spawn(process.execPath, ["src/pane.ts"], {
    cwd: root, env: { ...process.env, ENGRAM_DATA_DIR: f.dir, HERDR_BIN_PATH: fake, HERDR_WORKSPACE_ID: "w1", ENGRAM_FEED_CWD: "/w/app" },
  });
  t.after(() => child.kill());
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  const until = (needle: string) => new Promise<void>((resolve) => {
    const timer = setInterval(() => strip(out).includes(needle) && (clearInterval(timer), resolve()), 50);
    t.after(() => clearInterval(timer));
  });
  await until("Other memory"); // the focused pane's project, not the workspace's
  out = "";
  list("/w/app");
  await until("App memory");
  out = "";
  list("/nowhere"); // focused folder in no project: the workspace's
  await until("App memory");
  out = "";
  list("/w/other");
  await until("Other memory");
  out = "";
  list(null); // the feed pane itself is focused: the last folder stays, not the workspace's
  await new Promise((r) => setTimeout(r, 2500));
  assert.ok(!strip(out).includes("App memory"));
});
