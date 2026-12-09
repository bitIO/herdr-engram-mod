import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import type { Conflict, Detail, FeedEvent } from "../src/engram.ts";
import { displayOrder, maxScroll, render, textWidth, type View } from "../src/render.ts";

const now = Date.UTC(2026, 11, 4, 15);
const event = (id: number | string, over: Partial<FeedEvent> = {}): FeedEvent => ({
  id: String(id), kind: "saved", project: "herdr-engram", at: now - 18_000, title: `Title ${id}`, type: "decision", topic: "arch/live-feed",
  revision: 1, snippet: "snippet text", sessionId: "4f2a9999", sessionStarted: now - 360_000, sessionEnded: null, pinned: false, ...over,
});
const events = [
  event(4),
  event(3, { sessionId: "ses_9c1e000", at: now - 41 * 60_000, kind: "deleted", sessionStarted: now - 99 * 60_000, sessionEnded: now - 41 * 60_000 }),
  event(2, { kind: "updated", revision: 3, at: now - 240_000 }),
];
const view = (over: Partial<View> = {}): View => ({
  snapshot: { project: "herdr-engram", savedToday: 12, events, conflict: null }, error: null, selected: null, width: 64, height: 30, now, ...over,
});
const text = (v: View) => render(v).map(strip).join("\n");

test("cards grouped by session, with the mockup's glyphs, sections and footer", () => {
  const out = text(view());
  for (const expected of [
    "scope herdr-engram", "grouped by session", "12 saved today", "Now", "Last hour",
    "┌ session 4f2a  live  6m", "┌ session 9c1e  ended  58m long",
    "● saved    Title 4", "◐ updated  Title 2", "○ deleted  Title 3",
    "decision  arch/live-feed  rev 3", '"snippet text"', "a for all projects", "↑↓  move   enter  open   a  all projects   q  close",
  ]) assert.ok(out.includes(expected), expected);
  assert.match(out, /Title 4 +18s/);
  assert.ok(out.indexOf("Title 2") < out.indexOf("Title 3"), "same session stays in one card");
  assert.equal(out.match(/snippet text/g)?.length, 1);
  assert.deepEqual(displayOrder(events), ["4", "2", "3"]);
});

test("every frame fits the pane, even with long and wide text", () => {
  const long = [event(1, { title: "漢字🚀 ".repeat(40), topic: "t/".repeat(80) })];
  for (const width of [20, 36, 100]) {
    const lines = render(view({ width, height: 12, snapshot: { project: "p".repeat(90), savedToday: 1, events: long, conflict: null } }));
    assert.equal(lines.length, 12);
    for (const line of lines) assert.ok(textWidth(strip(line)) <= width, `${width}: ${strip(line)}`);
  }
});

test("memory text cannot inject terminal escapes", () => {
  const evil = [event(1, { title: "a\x1b]0;pwn\x07b\x1b[2Jc\u009b‮", snippet: "x\x1b[31m" })];
  const raw = render(view({ snapshot: { project: "p", savedToday: 0, events: evil, conflict: null } })).join("");
  assert.doesNotMatch(raw, /\x1b\]|\x1b\[2J|\x1b\[31m|\x07|\u009b|‮/);
});

test("selection scrolls into view", () => {
  const many = Array.from({ length: 40 }, (_, i) => event(40 - i));
  const snapshot = { project: "p", savedToday: 0, events: many, conflict: null };
  assert.doesNotMatch(text(view({ snapshot, height: 12 })), /Title 5 /);
  assert.match(text(view({ snapshot, height: 12, selected: "5" })), /Title 5 /);
});

test("empty, unmapped and error states say what is happening; errors keep the last feed", () => {
  assert.match(text(view({ snapshot: { project: "p", savedToday: 0, events: [], conflict: null } })), /No memory activity yet/);
  assert.match(text(view({ snapshot: { project: null, cwd: "/w/x" } })), /No engram project.*\n \/w\/x/);
  const out = text(view({ error: "cannot read engram database: database is locked" }));
  assert.match(out, /database is locked/);
  assert.match(out, /Title 4/);
});

const conflict: Conflict = {
  total: 1, at: now - 18_000, relation: "supersedes", confidence: 0.82, topic: "arch/live-feed",
  title: "Watch the WAL file", type: "decision", oldId: 1203, oldTitle: "Poll engram.db", oldType: "decision",
};

test("prompts and session start/end render with the mockup's glyphs inside their session card", () => {
  const mixed = [
    event("p", { kind: "prompt", title: "show conflicts\nfirst" }),
    event("o", { at: now - 240_000 }),
    event("s", { kind: "started", title: "/w/herdr-engram", at: now - 360_000 }),
    event("e", { kind: "ended", title: "## Goal\nMapped **schema**", sessionId: "ses_9c1e", at: now - 41 * 60_000, sessionEnded: now - 41 * 60_000 }),
  ];
  const out = text(view({ snapshot: { project: "p", savedToday: 1, events: mixed, conflict: null } }));
  assert.match(out, /› prompt   "show conflicts first" +18s/);
  assert.match(out, /▸ started  in herdr-engram +6m/);
  assert.match(out, /▪ ended    "Goal Mapped schema" +41m/);
  assert.match(out, /snippet text/, "newest observation keeps its snippet under a newer prompt");
  assert.doesNotMatch(out, /◆|pending|rev 0/);
});

test("pending conflicts are pinned above the feed, read-only", () => {
  const snapshot = { project: "p", savedToday: 12, events, conflict };
  const out = text(view({ snapshot }));
  for (const expected of [
    "12 saved today  1 pending", "┏━ ◆ 1 conflict waiting for judgment ━", "new  Watch the WAL file", "decision  18s ago",
    "old  Poll engram.db", "decision  #1203", "supersedes  conf 0.82 ████████░░", "arch/live-feed",
    "Judge it in your agent. This view is read-only.",
  ]) assert.ok(out.includes(expected), expected);
  assert.ok(out.indexOf("┗") < out.indexOf("┌ session"));
  assert.equal(out.match(/◆/g)?.length, 1, "not repeated as a feed card");
  // Pinned: still there when the selection has scrolled the feed.
  assert.match(text(view({ snapshot, height: 20, selected: "3" })), /◆ 1 conflict/);
  const many = text(view({ snapshot: { ...snapshot, conflict: { ...conflict, total: 10, relation: "", confidence: null } } }));
  assert.match(many, /10 conflicts waiting[^]*\+9 more pending/);
  assert.doesNotMatch(many, /conf 0|supersedes/);
  const small = text(view({ snapshot, height: 12 }));
  assert.match(small, /◆ 1 conflict waiting/);
  assert.match(small, /Title 4/);
  assert.doesNotMatch(small, /┏/);
});

test("conflict card fits any width and strips escapes", () => {
  const evil = { ...conflict, total: 3, title: "漢字🚀 \x1b[2J".repeat(30), oldTitle: "x\x07", topic: "t/".repeat(80) };
  for (const width of [20, 30, 36, 64, 120]) {
    const lines = render(view({ width, snapshot: { project: "p", savedToday: 1, events, conflict: evil } }));
    assert.doesNotMatch(lines.join(""), /\x1b\[2J|\x07/);
    for (const line of lines) assert.ok(textWidth(strip(line)) <= width, `${width}: ${strip(line)}`);
    if (width >= 30) assert.equal(new Set(lines.map(strip).filter((l) => /^ [┏┃┗]/.test(l)).map(textWidth)).size, 1);
  }
});

const detail: Detail = {
  id: "o:4127", kind: "updated", at: now - 240_000, created: now - 2 * 86_400_000, recordId: "4127",
  title: "sqlite3 hits SQLITE_BUSY in WAL", type: "bugfix", topic: "bug/sqlite-busy", scope: "project",
  project: "herdr-engram", revision: 3, sessionId: "4f2a9999", directory: "",
  body: "The pane polls engram.db.\n\n  - indented item\nadded a 250 ms timeout",
  previous: { version: 2, content: "The pane polls engram.db.\n\n  - indented item" },
  pinned: false, judgment: null,
};
const opened = (over: Partial<View> = {}, d: Detail | null | undefined = detail, scroll = 0) =>
  view({ snapshot: { project: "herdr-engram", savedToday: 1, events, conflict }, open: { detail: d, scroll }, ...over });

test("detail shows the whole memory under the pinned conflict line, as in the mockup", () => {
  const out = text(opened());
  for (const expected of [
    "┄ ◆ 1 conflict waiting for judgment", "← feed", "observation #4127  rev 3", "◐ updated  sqlite3 hits SQLITE_BUSY in WAL",
    "type    bugfix", "topic   bug/sqlite-busy", "scope   project", "project herdr-engram",
    "saved   2026-12-04 14:56:00 UTC", "4m ago, in session 4f2a", "first   2026-12-02 15:00:00 UTC", "revisions 1 → 3",
    "\n   The pane polls engram.db.\n", "\n     - indented item\n", "rev 2 → 3  + added a 250 ms timeout",
    "esc  back   ↑↓  scroll   [ ]  prev/next   p  pin   q  close",
  ]) assert.ok(out.includes(expected), expected);
  assert.doesNotMatch(out, /┌ session|enter/);
});

test("long memories wrap without losing text, scroll to the end, and fit any pane", () => {
  const body = Array.from({ length: 60 }, (_, i) => `word${i} ${"漢字 ".repeat(9)}`).join("\n") + `\n${"Z".repeat(500)}END`;
  const long = { ...detail, body, previous: null };
  const base = opened({ height: 14 }, long);
  const max = maxScroll(base);
  assert.ok(max > 60);
  assert.match(text(base), /word0 /);
  const end = text(opened({ height: 14 }, long, 9999));
  assert.match(end, /ZEND/);
  assert.doesNotMatch(end, /word0 /);
  assert.match(end, /← feed/, "header stays pinned");
  for (const width of [20, 40, 100]) {
    const all = render(opened({ width, height: 2000 }, long)).map(strip);
    for (const line of all) assert.ok(textWidth(line) <= width, `${width}: ${line}`);
    assert.equal(all.join("").match(/Z/g)?.length, 500);
    assert.equal(all.join("").match(/漢/g)?.length, 540);
  }
});

test("detail strips escapes from every memory field", () => {
  const bad = "a\x1b]0;pwn\x07\x1b[2J\u009b‮";
  const evil = { ...detail, title: bad, type: bad, topic: bad, scope: bad, project: bad, sessionId: bad, body: bad, previous: { version: 2, content: "" } };
  for (const d of [evil, { ...evil, id: "s:1", kind: "started" as const, directory: bad }])
    assert.doesNotMatch(render(opened({}, d)).join(""), /\x1b\]|\x1b\[2J|\x07|\u009b|‮/);
});

test("prompt, session, deleted, loading and gone states", () => {
  const prompt = text(opened({}, { ...detail, id: "p:7", recordId: "7", kind: "prompt", title: "", body: "show conflicts first", previous: null }));
  assert.match(prompt, /prompt #7[^]*› prompt[^]*sent    2026[^]*show conflicts first/);
  assert.doesNotMatch(prompt, /rev |topic/);
  const session = text(opened({}, { ...detail, id: "e:4f2a9999", kind: "ended", directory: "/w/app", body: "", previous: null }));
  assert.match(session, /▪ ended  session 4f2a[^]*dir     \/w\/app[^]*No session summary/);
  assert.match(text(opened({}, { ...detail, kind: "deleted" })), /○ deleted[^]*deleted 2026/);
  assert.match(text(view({ open: { detail: undefined, scroll: 0 } })), /Reading engram/);
  assert.match(text(opened({}, null)), /no longer in engram/);
});

test("all projects renders the mockup's one-line log with a project column", () => {
  const rows = [
    event("c", { kind: "conflict", title: "Watch the WAL file" }),
    event("a", { project: "a-very-long-project-name", at: now - 60_000, sessionId: "x" }),
    event("p", { kind: "prompt", project: "api-gateway", title: "why 429s?", at: now - 120_000 }),
    event("e", { kind: "ended", project: "dotfiles", title: "Moved nvm", at: now - 61 * 60_000 }),
  ];
  const snapshot = { project: "all projects", savedToday: 16, events: rows, conflict, all: { workspace: "herdr-engram", older: 38 } };
  const v = view({ snapshot, width: 70, now: now + 1000 });
  const out = text(v);
  for (const expected of [
    "scope all projects  a for herdr-engram", "newest first, one line each", "16 saved today  1 pending",
    " age  kind      project      title",
    " 19s ◆ conflict herdr-engram Watch the WAL file",
    "  1m ● saved    a-very-long… Title a",
    '  2m › prompt   api-gateway  "why 429s?"',
    " ── 14:00 UTC ───", "  1h ▪ ended    dotfiles     \"Moved nvm\"", "… 38 older events", "a  this project",
  ]) assert.ok(out.includes(expected), expected);
  assert.doesNotMatch(out, /┏|┌ session/);
  assert.deepEqual(displayOrder(rows, true), ["c", "a", "p", "e"]);
  for (const line of render({ ...v, width: 24 })) assert.ok(textWidth(strip(line)) <= 24);
  const evil = { ...snapshot, events: [event(1, { project: "p\x1b[2J" })], all: { workspace: "w\x1b[2J", older: 0 } };
  assert.doesNotMatch(render(view({ snapshot: evil })).join(""), /\x1b\[2J/);
  assert.match(text(view({ snapshot: { ...snapshot, all: { workspace: null, older: 0 } } })), /a for this project/);
});

test("detail footer offers pin/unpin, and resolve only for a memory with a pending conflict", () => {
  const footer = (d: Detail, action?: NonNullable<View["open"]>["action"]) =>
    strip(render(view({ snapshot: { project: "p", savedToday: 1, events, conflict: null }, open: { detail: d, scroll: 0, action }, width: 100 })).at(-1)!);
  assert.match(footer(detail), /p  pin/);
  assert.doesNotMatch(footer(detail), /resolve/);
  assert.match(footer({ ...detail, pinned: true, judgment: "rel-1" }), /p  unpin   r  resolve/);
  assert.doesNotMatch(footer({ ...detail, id: "p:1" }), /p  pin/);
  assert.match(footer(detail, { step: "pick", index: 0 }), /enter  select/);
  assert.match(footer(detail, { step: "confirm", relation: "supersedes" }), /y  confirm/);
});

test("detail shows the pinned marker, the relation picker, the confirm step and write outcomes", () => {
  const d = { ...detail, pinned: true, judgment: "rel-1" };
  const show = (open: NonNullable<View["open"]>, notice: View["notice"] = null) =>
    text(view({ snapshot: { project: "p", savedToday: 1, events, conflict: null }, open, notice, height: 40 }));
  assert.match(show({ detail: d, scroll: 0 }), /★ pinned/);
  const pick = show({ detail: d, scroll: 0, action: { step: "pick", index: 1 } });
  for (const r of ["supersedes", "conflicts_with", "related", "compatible", "scoped", "not_conflict"]) assert.ok(pick.includes(r), r);
  assert.match(pick, /▸ conflicts_with/);
  assert.match(show({ detail: d, scroll: 0, action: { step: "confirm", relation: "scoped" } }), /Record this conflict as scoped\?/);
  assert.match(show({ detail: d, scroll: 0 }, { text: "engram's HTTP API is not reachable", error: true }), /not reachable/);
  const pinnedFeed = text(view({ snapshot: { project: "p", savedToday: 1, events: [event(1, { pinned: true })], conflict: null } }));
  assert.match(pinnedFeed, /Title 1 ★/);
});
