import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import type { FeedEvent } from "../src/engram.ts";
import { displayOrder, render, textWidth, type View } from "../src/render.ts";

const now = Date.UTC(2026, 11, 4, 15);
const event = (seq: number, over: Partial<FeedEvent> = {}): FeedEvent => ({
  seq, kind: "saved", at: now - 18_000, title: `Title ${seq}`, type: "decision", topic: "arch/live-feed",
  revision: 1, snippet: "snippet text", sessionId: "4f2a9999", sessionStarted: now - 360_000, sessionEnded: null, ...over,
});
const events = [
  event(4),
  event(3, { sessionId: "ses_9c1e000", at: now - 41 * 60_000, kind: "deleted", sessionStarted: now - 99 * 60_000, sessionEnded: now - 41 * 60_000 }),
  event(2, { kind: "updated", revision: 3, at: now - 240_000 }),
];
const view = (over: Partial<View> = {}): View => ({
  snapshot: { project: "herdr-engram", savedToday: 12, events }, error: null, selected: null, width: 64, height: 30, now, ...over,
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
  assert.deepEqual(displayOrder(events), [4, 2, 3]);
});

test("every frame fits the pane, even with long and wide text", () => {
  const long = [event(1, { title: "漢字🚀 ".repeat(40), topic: "t/".repeat(80) })];
  for (const width of [20, 36, 100]) {
    const lines = render(view({ width, height: 12, snapshot: { project: "p".repeat(90), savedToday: 1, events: long } }));
    assert.equal(lines.length, 12);
    for (const line of lines) assert.ok(textWidth(strip(line)) <= width, `${width}: ${strip(line)}`);
  }
});

test("memory text cannot inject terminal escapes", () => {
  const evil = [event(1, { title: "a\x1b]0;pwn\x07b\x1b[2Jc\u009b‮", snippet: "x\x1b[31m" })];
  const raw = render(view({ snapshot: { project: "p", savedToday: 0, events: evil } })).join("");
  assert.doesNotMatch(raw, /\x1b\]|\x1b\[2J|\x1b\[31m|\x07|\u009b|‮/);
});

test("selection scrolls into view", () => {
  const many = Array.from({ length: 40 }, (_, i) => event(40 - i));
  const snapshot = { project: "p", savedToday: 0, events: many };
  assert.doesNotMatch(text(view({ snapshot, height: 12 })), /Title 5 /);
  assert.match(text(view({ snapshot, height: 12, selected: 5 })), /Title 5 /);
});

test("empty, unmapped and error states say what is happening; errors keep the last feed", () => {
  assert.match(text(view({ snapshot: { project: "p", savedToday: 0, events: [] } })), /No observation changes yet/);
  assert.match(text(view({ snapshot: { project: null, cwd: "/w/x" } })), /No engram project.*\n \/w\/x/);
  const out = text(view({ error: "cannot read engram database: database is locked" }));
  assert.match(out, /database is locked/);
  assert.match(out, /Title 4/);
});
