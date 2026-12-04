import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import type { Conflict, FeedEvent } from "../src/engram.ts";
import { displayOrder, render, textWidth, type View } from "../src/render.ts";

const now = Date.UTC(2026, 11, 4, 15);
const event = (id: number | string, over: Partial<FeedEvent> = {}): FeedEvent => ({
  id: String(id), kind: "saved", at: now - 18_000, title: `Title ${id}`, type: "decision", topic: "arch/live-feed",
  revision: 1, snippet: "snippet text", sessionId: "4f2a9999", sessionStarted: now - 360_000, sessionEnded: null, ...over,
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
    "decision  arch/live-feed  rev 3", '"snippet text"', "↑↓  move   q  close",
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
