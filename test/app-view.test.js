// Renders main.js with stand-ins for the app's modules: `herdr-app check` only sees the first, empty frame.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, HOME } from "../fixtures/app-engram.js";
import { hasEngram, startEngram } from "./engram-server.js";

const element = () => {
  const node = { kids: [], handlers: {}, calls: {} };
  const proxy = new Proxy(node, {
    get(_, name) {
      if (name in node) return node[name];
      if (name === "then") return undefined;
      return (...args) => {
        node.calls[name] = args;
        if (name === "child") node.kids.push(args[0]);
        else if (name === "children") node.kids.push(...args[0]);
        else if (name === "id") node.key = args[0];
        else if (name === "aria_selected") node.selected = args[0];
        else if (name === "on_click") node.handlers.click = args[0];
        else if (name === "when" && args[0]) args[1](proxy);
        return proxy;
      };
    },
  });
  return proxy;
};
const text = (n) => (typeof n === "string" ? n : n.kids.map(text).join("|"));
const find = (n, key) => (typeof n === "string" ? null : n.key === key ? n : n.kids.map((k) => find(k, key)).find(Boolean));

const dir = mkdtempSync(join(tmpdir(), "engram-view-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
const db = fixture(dir);
let target = db; // the database the mod reads: the fixture, or an isolated engram's
const calls = [], timers = [], commands = [];
const store = new Map(), posted = [], badges = [], closed = [];
let blockProps = null, panelHidden = false;
let hcFake = null; // (args) => stdout of the fake hc; null: no hc
const files = new Map(); // fake ~/.claude/sessions
let visible = true, space = `${HOME}/dev/alpha`, pane = null;
globalThis.fake = {
  element,
  herdr: {
    spaces: () => [{ active: true, folder: space }],
    focused: () => (pane ? { cwd: pane } : null),
    // Same arguments the mod builds, pointed at the fixture instead of ~/.engram.
    readTextFile: async (path) => files.get(path) ?? null,
    exec: async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === "hc") return hcFake ? { code: 0, stdout: hcFake(args), stderr: "" } : { code: 1, stdout: "", stderr: "no hc" };
      return { code: 0, stdout: execFileSync(cmd, args.map((a) => (a.endsWith("/.engram/engram.db") ? target : a)), { encoding: "utf8" }), stderr: "" };
    },
    home: () => HOME,
    theme: () => ({ accent: "ACC", border: "BRD", selected: "SEL", raised: "RAI" }),
    run: (name, args) => calls.push({ run: name, args }),
    window: () => ({ visible }),
    layout: () => ({ type: "row", children: [{ id: "engram-panel", hidden: panelHidden, children: [{ id: "engram", content: { mod: "engram" } }] }] }),
    props: () => blockProps,
    closeOverlay: (id) => closed.push(id),
    nextCommand: () => new Promise((resolve) => commands.push(resolve)),
    checking: () => false,
    shared: (key) => store.get(key),
    setShared: (key, value) => store.set(key, structuredClone(value)),
    notify: (n) => `toast-${posted.push(n)}`,
    setBadge: (text) => badges.push(text),
  },
};
const stub = (source) => ({ shortCircuit: true, format: "module", source });
const herdr = Object.keys(globalThis.fake.herdr).map((k) => `export const ${k} = globalThis.fake.herdr.${k};`).join("");
registerHooks({
  resolve: (specifier, context, next) => (["gpui-kit", "gpui-base", "herdr"].includes(specifier) ? { shortCircuit: true, url: `fake:${specifier}` } : next(specifier, context)),
  load: (url, context, next) => {
    if (url === "fake:herdr") return stub(herdr);
    if (url === "fake:gpui-kit") return stub("export class View {} export const div = () => globalThis.fake.element(); export const svg = div;");
    if (url === "fake:gpui-base") return stub("export const h_flex = () => globalThis.fake.element(); export const v_flex = h_flex; export const TextView = { markdown: (id, source) => globalThis.fake.element().child(source) };"
      + " class State { constructor() { this.v = ''; } static new() { return new State(); } set_value(v) { this.v = v; } value() { return this.v; } }"
      + " export const InputState = State, TextareaState = State; export const Input = { new: () => globalThis.fake.element() }, Textarea = Input;");
    return next(url, context);
  },
});
// The fixture is dated: pin the clock to it.
const { NOW } = await import("../fixtures/app-engram.js");
Date.now = () => NOW;
const { default: Engram } = await import("../app/mods/engram/main.js");

const readOnly = (c) => c.run || (c.cmd === "sqlite3" && c.args[0] === "-readonly") || (c.cmd === "hc" && ["ls", "get"].includes(c.args[0]));
const jobs = [];
const cx = { notify() {}, spawn: (f) => jobs.push(f(cx)), timer: { every: (ms, f) => timers.push({ ms, f }), after: (ms, f) => timers.push({ ms, f }) } };
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("the block shows the feed, toggles scope, polls gently and closes", async () => {
  const view = new Engram();
  view.init(null, cx);
  await settle();
  let screen = view.render(cx);
  for (const part of ["engram", "alpha", "Feed", "Project", "All", "1 conflict waiting for judgment", "Conflicts", "NOW", "LAST HOUR", "session live", "live", "3 more in this session", "Sync degraded", "last change 18s ago"]) {
    assert.ok(text(screen).includes(part), part);
  }
  assert.ok(!text(screen).includes("beta"));

  find(screen, "scope-all").handlers.click({}, cx);
  await settle();
  screen = view.render(cx);
  for (const part of ["all projects", "beta", "2 projects active today", "Conflict"]) assert.ok(text(screen).includes(part), part);

  commands.shift()("toggle"); // the palette / key command
  await settle();
  assert.ok(!text(view.render(cx)).includes("beta"));

  const poll = timers.find((t) => t.ms === 3000);
  const before = calls.length;
  visible = false;
  poll.f(cx);
  await settle();
  assert.equal(calls.length, before);

  assert.ok(calls.every((c) => readOnly(c)));
  find(view.render(cx), "close").handlers.click({}, cx);
  assert.deepEqual(calls.at(-1), { run: "layout.hide", args: { id: "engram-panel" } });
});

test("clicking a type filters and highlights it, survives scope and polls, and clears", async () => {
  visible = true;
  space = `${HOME}/dev/alpha`;
  const view = new Engram();
  view.init(null, cx);
  await settle();
  const body = () => text(find(view.render(cx), "engram-body"));
  const click = (key) => find(view.render(cx), key).handlers.click({}, cx);
  const selected = () => ["Saved", "Updated", "Prompts", "Sessions", "Conflicts"].filter((l) => find(view.render(cx), `type-${l}`).selected);
  assert.deepEqual([selected(), find(view.render(cx), "clear-filter")], [[], undefined]);

  click("type-Prompts");
  assert.deepEqual(selected(), ["Prompts"]);
  assert.ok(find(view.render(cx), "observation:save:o1") === undefined && find(view.render(cx), "prompt:save:p1"));
  assert.ok(!body().includes("waiting for judgment")); // another type: the pinned conflict hides
  assert.equal(text(find(view.render(cx), "clear-filter")), "× Prompts");

  timers.findLast((t) => t.ms === 3000).f(cx); // a poll keeps it
  await settle();
  click("scope-all"); // and so does the scope
  await settle();
  assert.deepEqual(selected(), ["Prompts"]);
  assert.ok(find(view.render(cx), "prompt:save:p1") && !body().includes("beta"));

  click("type-Prompts"); // again: cleared
  assert.deepEqual(selected(), []);
  assert.ok(body().includes("beta"));

  click("scope-project");
  await settle();
  click("type-Conflicts");
  assert.ok(body().includes("waiting for judgment"));
  assert.ok(!body().includes("No conflicts") && !find(view.render(cx), "prompt:save:p1"));
  click("clear-filter");
  assert.deepEqual(selected(), []);
  assert.ok(find(view.render(cx), "prompt:save:p1"));

  space = `${HOME}/dev/beta`; // beta has no prompts
  click("type-Prompts");
  timers.findLast((t) => t.ms === 3000).f(cx);
  await settle();
  assert.ok(body().includes("No prompts in the last 24 hours."));
  space = `${HOME}/dev/alpha`;
  assert.ok(calls.every((c) => readOnly(c)));
});

test("an unchanged poll does not redraw a filtered feed", async () => {
  const view = new Engram();
  view.init(null, cx);
  await settle();
  view.select("Saved", cx);
  let redraws = 0;
  const counting = { ...cx, notify: () => redraws++, spawn: (f) => jobs.push(f(counting)) };
  const poll = timers.findLast((t) => t.ms === 3000);
  poll.f(counting);
  await settle();
  assert.equal(redraws, 0);
});

test("a card opens the memory behind it, with status pinned, and back returns to the feed", async () => {
  visible = true;
  const view = new Engram();
  view.init(null, cx);
  await settle();
  find(view.render(cx), "observation:update:o2").handlers.click({}, cx);
  await settle();
  let screen = text(view.render(cx));
  for (const part of ["Sync degraded", "pushed 3s ago", "1 conflict waiting for judgment", "‹ Feed", "Observation #2", "SQLITE_BUSY", "Updated", "4m ago", "alpha, project scope", "**Fix**: add a timeout", "Rev 2 → 3"]) {
    assert.ok(screen.includes(part), part);
  }
  assert.ok(!screen.includes("NOW"));

  find(view.render(cx), "back").handlers.click({}, cx);
  assert.ok(text(view.render(cx)).includes("NOW"));

  find(view.render(cx), "attention").handlers.click({}, cx);
  await settle();
  screen = text(view.render(cx));
  for (const part of ["Watch the WAL", "0.82", "possible conflict", "Token overflow"]) assert.ok(screen.includes(part), part);

  space = `${HOME}/dev/beta`; // another space: the next poll leaves the detail
  timers.findLast((t) => t.ms === 3000).f(cx);
  await settle();
  assert.ok(!text(view.render(cx)).includes("‹ Feed"));
  find(view.render(cx), "observation:save:o5").handlers.click({}, cx);
  await settle();
  view.show(true, cx); // changing scope leaves the detail
  await settle();
  assert.ok(text(view.render(cx)).includes("all projects"));
  assert.ok(!text(view.render(cx)).includes("‹ Feed"));
  assert.ok(calls.every((c) => readOnly(c)));
});

test("announces a new conflict and sync changes once, even while hidden, and badges pending items", async () => {
  visible = false;
  store.clear();
  posted.length = badges.length = closed.length = 0;
  const writable = new DatabaseSync(db);
  const first = new Engram(), second = new Engram();
  first.init(null, cx);
  await settle();
  assert.deepEqual([posted.length, badges.at(-1)], [0, "1"]); // baseline: badge, no toasts
  second.init(null, cx);
  await settle();
  const watchers = timers.filter((t) => t.ms === 10000).slice(-2);
  const tick = async () => { for (const w of watchers) w.f(cx); await settle(); };

  writable.exec("insert into memory_relations values ('r9', 'o5', 'o3', 'pending', null, 0.9, 'pending', null, '2026-12-04 11:59:59')");
  writable.exec("update sync_state set lifecycle = 'degraded', consecutive_failures = 3, last_error = '401 Unauthorized'");
  await tick();
  assert.deepEqual(posted.map((n) => n.title), ["Conflict in beta", "Sync failing"]);
  assert.deepEqual(posted[0].action, { name: "layout.show", args: { id: "engram-panel" } });
  assert.equal(badges.at(-1), "3");
  await tick();
  assert.equal(posted.length, 2);

  writable.exec("update memory_relations set judgment_status = 'judged'; update sync_state set lifecycle = 'healthy', consecutive_failures = 0");
  await tick();
  assert.deepEqual(posted.map((n) => n.title).slice(2), ["Sync caught up"]);
  assert.deepEqual(closed, ["toast-2"]); // the sticky failing toast
  assert.equal(badges.at(-1), null);
  writable.close();
  assert.ok(calls.every((c) => readOnly(c)));
});

test("a fresh run never closes an overlay id persisted by an earlier one", async () => {
  store.set("engram.watch", { conflicts: [], sync: { state: "failing", since: 0, waiting: 1, toast: "o3" } });
  posted.length = closed.length = 0;
  new Engram().init(null, cx); // the fixture is healthy by now: this run sees the recovery
  await settle();
  assert.deepEqual(posted.map((n) => n.title), ["Sync caught up"]);
  assert.deepEqual(closed, []);
});

test("the tab-bar button shows or hides the panel, and announces without polling the feed", async () => {
  blockProps = { role: "toggle" };
  panelHidden = true;
  store.clear();
  badges.length = 0;
  const [before, polls, listening] = [calls.length, timers.filter((t) => t.ms === 3000).length, commands.length];
  const button = new Engram();
  button.init(null, cx);
  await settle();
  assert.equal(calls.length, before + 1); // only the watch query
  assert.equal(badges.length, 1);
  assert.equal(timers.filter((t) => t.ms === 3000).length, polls);
  assert.equal(commands.length, listening); // engram.toggle stays the panel's
  const screen = button.render(cx);
  assert.equal(text(screen), "|engram");
  find(screen, "toggle-engram").handlers.click({}, cx);
  assert.deepEqual(calls.at(-1), { run: "layout.toggle", args: { id: "engram-panel" } });
  blockProps = null;
});

test("in a dialog, × closes the dialog and leaves the panel alone", async () => {
  blockProps = { overlay: "o9" };
  const view = new Engram();
  view.init(null, cx);
  await settle();
  const before = calls.filter((c) => c.run).length;
  find(view.render(cx), "close").handlers.click({}, cx);
  assert.equal(closed.at(-1), "o9");
  assert.equal(calls.filter((c) => c.run).length, before);
  blockProps = null;
});

test("the mod never docks itself, and ships a show / hide command and key", () => {
  const json = (file) => JSON.parse(readFileSync(new URL(`../app/${file === "keys.json" ? file : `mods/engram/${file}`}`, import.meta.url), "utf8"));
  assert.equal(json("mod.json").place, "none");
  assert.deepEqual(json("mod.json").palette.map((p) => p.command), ["layout.toggle", "engram.toggle", "mod.open"]);
  assert.deepEqual(json("mod.json").palette[0].args, { id: "engram-panel" });
  assert.deepEqual(json("keys.json"), { global: { "cmd-alt-e": "layout.toggle:engram-panel" } });
});

test("the focused pane's folder picks the project over the active space's", async () => {
  space = `${HOME}/dev/alpha`;
  pane = `${HOME}/dev/beta`;
  const view = new Engram();
  view.init(null, cx);
  await settle();
  assert.equal(view.feed.folder, pane);
  pane = null;
  view.refresh(cx);
  await settle();
  assert.equal(view.feed.folder, space);
});

test("switching the focused folder to another project pulses the chip once; loads and polls of the same project don't", async () => {
  space = `${HOME}/dev/alpha`;
  pane = null;
  const view = new Engram();
  view.init(null, cx);
  await settle();
  const chip = () => find(view.render(cx), "project-chip");
  const cued = () => Boolean(chip().calls.loop) && chip().calls.border_color[0] === "ACC";
  assert.equal(chip().kids[0], "alpha");
  assert.equal(cued(), false); // first load
  view.refresh(cx);
  await settle();
  assert.equal(cued(), false); // poll, same project

  pane = `${HOME}/dev/beta`;
  view.refresh(cx);
  await settle();
  assert.equal(chip().kids[0], "beta");
  assert.deepEqual(chip().calls.loop, ["opacity", { from: 1, to: 0.35, period: 450 }]);
  assert.equal(cued(), true);

  view.refresh(cx);
  await settle();
  assert.equal(cued(), true); // a poll of the new project doesn't restart or clear it

  timers.findLast((t) => t.ms === 900).f(cx); // the cue ends
  assert.equal(cued(), false);
  assert.equal(chip().calls.border_color[0], "BRD");
  pane = null;
});

test("pin, unpin and resolve a conflict from the detail, through engram's API only", { skip: !hasEngram }, async () => {
  const server = await startEngram();
  const saved = { port: process.env.ENGRAM_PORT, now: Date.now };
  process.env.ENGRAM_PORT = String(server.port);
  target = server.db;
  Date.now = () => saved.now.call(Date); // the isolated store is dated today
  space = "/tmp/p";
  pane = null;
  const sql = (q) => execFileSync("sqlite3", ["-readonly", server.db, q], { encoding: "utf8" }).trim();
  try {
    const view = new Engram();
    view.init(null, cx);
    await settle();
    const key = sql("select sync_id from observations where id = 1");
    view.open({ id: `observation:save:${key}`, entity: "observation", key, kind: "observation", label: "Saved", time: Date.now() }, cx);
    await settle();
    assert.ok(text(view.render(cx)).includes("Pin"));
    assert.ok(!text(view.render(cx)).includes("Unpin"));

    find(view.render(cx), "pin").handlers.click({}, cx);
    await settle();
    assert.equal(sql("select pinned from observations where id = 1"), "1");
    assert.ok(text(view.render(cx)).includes("Unpin")); // the detail reflects it on the next read
    view.open(null, cx);
    await settle();
    assert.ok(text(view.render(cx)).includes("pinned")); // and so does the feed

    view.open({ id: `observation:save:${key}`, entity: "observation", key, kind: "observation", label: "Saved", time: Date.now() }, cx);
    await settle();
    find(view.render(cx), "pin").handlers.click({}, cx);
    await settle();
    assert.equal(sql("select pinned from observations where id = 1"), "0");

    // API unreachable: a clear message, nothing changes.
    process.env.ENGRAM_PORT = "1";
    find(view.render(cx), "pin").handlers.click({}, cx);
    await settle();
    assert.ok(text(view.render(cx)).includes("Can't reach engram's HTTP API"));
    assert.equal(sql("select pinned from observations where id = 1"), "0");
    process.env.ENGRAM_PORT = String(server.port);

    const rel = sql("select sync_id from memory_relations where judgment_status = 'pending'");
    view.open({ id: rel, entity: "conflict", key: rel, kind: "conflict", label: "Conflict", time: Date.now() }, cx);
    await settle();
    assert.equal(find(view.render(cx), "pin"), undefined); // a conflict has no pin
    find(view.render(cx), "resolve").handlers.click({}, cx);
    for (const r of ["supersedes", "conflicts_with", "related", "compatible", "scoped", "not_conflict"]) assert.ok(find(view.render(cx), `relation-${r}`), r);
    find(view.render(cx), "relation-scoped").handlers.click({}, cx);
    assert.ok(text(view.render(cx)).includes("Mark this conflict as scoped"));
    assert.equal(sql("select judgment_status from memory_relations"), "pending"); // not written before the confirm
    find(view.render(cx), "cancel").handlers.click({}, cx);
    assert.equal(sql("select judgment_status from memory_relations"), "pending");
    find(view.render(cx), "relation-scoped").handlers.click({}, cx); // cancel from the confirm goes back to the picker
    find(view.render(cx), "confirm").handlers.click({}, cx);
    await settle();
    assert.equal(sql("select relation || ' ' || judgment_status from memory_relations"), "scoped judged");
    assert.equal(find(view.render(cx), "resolve"), undefined);
    view.open(null, cx);
    await settle();
    assert.ok(!text(view.render(cx)).includes("waiting for judgment"));

    assert.ok(calls.filter((c) => c.cmd === "sqlite3").every((c) => c.args[0] === "-readonly"));
  } finally {
    Date.now = saved.now;
    if (saved.port === undefined) delete process.env.ENGRAM_PORT; else process.env.ENGRAM_PORT = saved.port;
    target = db;
    server.stop();
  }
});

test("a session header and its detail name the herdr terminal that runs it; unknown sessions keep the plain header", async () => {
  space = `${HOME}/dev/alpha`; pane = null; panelHidden = false; Date.now = () => NOW;
  const from = calls.length;
  hcFake = (args) => args[0] === "ls"
    ? JSON.stringify({ terminals: [{ address: "t3", agent: "claude-code", state: "live", where: "Mis cosas / 3" }] })
    : JSON.stringify({ foreground: { pid: 77 } });
  files.set(`${HOME}/.claude/sessions/77.json`, JSON.stringify({ sessionId: "live-1" }));
  const view = new Engram();
  view.init(null, cx);
  await settle();
  const screen = view.render(cx);
  assert.ok(text(screen).includes("Mis cosas / 3 · claude-code"));
  assert.equal(text(screen).split("claude-code").length, 2); // only live-1, not done-1
  view.open(find(screen, "observation:save:o1") ? { id: "x", entity: "observation", key: "o1", kind: "observation", label: "Saved", session: "live-1", time: NOW } : null, cx);
  await settle();
  assert.ok(text(view.render(cx)).includes("Mis cosas / 3 · claude-code"));
  assert.ok(calls.slice(from).every(readOnly));
  assert.ok(calls.slice(from).some((c) => c.cmd === "hc"));
  hcFake = null;
});
