// Pure ANSI rendering of the feed, following specs/cli.html.
import type { Agent } from "./agents.ts";
import { RELATIONS, type Relation } from "./api.ts";
import type { Activity, Conflict, Detail, FeedEvent, Snapshot, Sync } from "./engram.ts";

export type View = {
  snapshot: Snapshot | null;
  error: string | null;
  selected: string | null; // event id; null follows the newest event
  width: number;
  height: number;
  now: number;
  // The open event, if any; detail is undefined while loading and null once the record is gone.
  open?: { detail: Detail | null | undefined; scroll: number; action?: Action } | null;
  notice?: { text: string; error: boolean } | null; // outcome of the last write
  agents?: Map<string, Agent>; // engram session id → the herdr terminal that ran it
  sync?: Sync; // for the s screen
  manage?: { index: number } | null; // the blocked-projects screen replaces the feed
};

// Resolving a conflict: pick a relation, then confirm it.
export type Action = { step: "pick"; index: number } | { step: "confirm"; relation: Relation };

type Span = [text: string, style?: string];
type Line = { spans: Span[]; right?: Span[]; id?: string };

const BOLD = "1;38;5;255", DIM = "38;5;243", TEAL = "38;5;73", BLUE = "38;5;68", CORAL = "38;5;209";
const GLYPH = { saved: "●", updated: "◐", deleted: "○", prompt: "›", started: "▸", ended: "▪", conflict: "◆" };
const MINUTE = 60_000, HOUR = 60 * MINUTE;

export function age(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

// Memory text is untrusted: strip escape and control characters before it reaches the terminal.
const printable = (text: string) =>
  text.replace(/[\p{Cc}‎‏‪-‮⁦-⁩]/gu, "");
export const clean = (text: string) => printable(text.replace(/\s+/g, " ")).trim();

const WIDE = /[\p{Emoji_Presentation}ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/u;
const charWidth = (c: string) => (/[\p{Mn}\p{Me}\p{Cf}]/u.test(c) ? 0 : WIDE.test(c) ? 2 : 1);
export const textWidth = (text: string) => [...text].reduce((n, c) => n + charWidth(c), 0);

export function fit(text: string, max: number): string {
  if (textWidth(text) <= max) return text;
  let out = "", used = 1;
  for (const c of text) {
    if ((used += charWidth(c)) > max) break;
    out += c;
  }
  return max > 0 ? `${out}…` : "";
}

function paint(line: Line, width: number, selected: boolean): string {
  const right = line.right ?? [];
  const rightWidth = right.reduce((n, [t]) => n + textWidth(t), 0);
  let room = width - (rightWidth ? rightWidth + 2 : 0);
  const spans: Span[] = [];
  for (const [text, style] of line.spans) {
    const t = fit(text, room);
    room -= textWidth(t);
    spans.push([t, style]);
  }
  if (rightWidth && rightWidth < width) {
    const used = spans.reduce((n, [t]) => n + textWidth(t), 0);
    spans.push([" ".repeat(Math.max(0, width - rightWidth - used - 1))], ...right);
  }
  const bg = selected ? ";48;5;236" : "";
  return spans.map(([t, style]) => (style || bg ? `\x1b[0;${style ?? ""}${bg}m${t}\x1b[0m` : t)).join("");
}

const shortSession = (id: string) => (id.startsWith("manual-") ? id : id.replace(/^ses_/, "").slice(0, 4) || "?");

const plain = (text: string) => clean(text.replace(/\*\*|#+ /g, ""));

const TOKEN_MAX = 80; // herdr's limit for a token value

// The sidebar token, with the exact strings of specs/cli.html: an attention state leads so it survives truncation.
export function token({ saved, live, conflict }: Activity, sync: Sync): string {
  const attention = !sync || sync.state === "ok" ? "" : `sync ${sync.state}: ${sync.waiting} ${sync.state === "failing" ? "waiting" : "behind"}`;
  let value: string;
  if (conflict) {
    const head = `engram ${GLYPH.conflict} ${conflict.total} ${conflict.total === 1 ? "conflict" : "conflicts"}: `;
    const tail = attention && `  ${attention}`;
    const room = TOKEN_MAX - textWidth(`${head}“” vs “”${tail}`);
    const [title, old] = [plain(conflict.title), plain(conflict.oldTitle)];
    // The newer title gets the room; the older one keeps at least 40% if it needs it.
    const first = fit(title, Math.max(room - Math.min(textWidth(old), Math.floor(room * 0.4)), 1));
    value = `${head}“${first}” vs “${fit(old, Math.max(room - textWidth(first), 1))}”${tail}`;
  } else {
    const calm = [`${GLYPH.saved} ${saved} saved/1h`, live ? `${GLYPH.started} ${live} live` : "", sync?.state === "ok" ? `sync ok${sync.ignored ? ` (${sync.ignored} ignored)` : ""}` : ""];
    value = `engram ${[attention, ...calm].filter(Boolean).join("  ")}`;
  }
  return [...value].slice(0, TOKEN_MAX).join("");
}

function label(e: FeedEvent): string {
  if (e.kind === "prompt") return `"${clean(e.title)}"`;
  if (e.kind === "started") return `in ${clean(e.title.replace(/\/+$/, "").split("/").pop() ?? "") || "/"}`;
  if (e.kind === "ended") return plain(e.title) ? `"${plain(e.title)}"` : "session ended";
  return (clean(e.title) || "(untitled)") + (e.pinned ? " ★" : "");
}

function card(events: FeedEvent[], now: number, newest: string | undefined, agent?: Agent): Line[] {
  const { sessionId, sessionStarted: start, sessionEnded: end, at } = events[0];
  const head: Span[] = [[" ┌ ", BLUE], [`session ${clean(shortSession(sessionId))}`, BOLD]];
  if (agent) head.push([`  ${clean(agent.label)} · ${agent.agent}`, TEAL]);
  if (end && start) head.push([`  ended  ${age(end - start)} long`, DIM]);
  else if (end) head.push(["  ended", DIM]);
  else if (start && now - at < HOUR) head.push([`  live  ${age(now - start)}`, DIM]);
  const rail: Span = [" │ ", BLUE];
  const lines: Line[] = [{ spans: head }, { spans: [rail] }];
  for (const e of events) {
    const observation = e.kind === "saved" || e.kind === "updated" || e.kind === "deleted";
    lines.push({
      id: e.id,
      spans: [rail, [`${GLYPH[e.kind]} ${e.kind.padEnd(9)}`, TEAL], [label(e), observation && e.kind !== "deleted" ? BOLD : DIM]],
      right: [[age(now - e.at), DIM]],
    });
    if (e.kind === "saved" || e.kind === "updated") {
      const meta = [e.type, e.topic, e.revision ? `rev ${e.revision}` : ""].map(clean).filter(Boolean).join("  ");
      lines.push({ id: e.id, spans: [rail, [`  ${meta}`, DIM]] });
      if (e.id === newest && e.snippet) lines.push({ id: e.id, spans: [rail, [`  "${fit(clean(e.snippet), 200)}"`, DIM]] });
    }
    lines.push({ spans: [rail] });
  }
  lines[lines.length - 1] = { spans: [[" └", BLUE]] };
  return [...lines, { spans: [] }];
}

function body(events: FeedEvent[], now: number, agents?: View["agents"]): Line[] {
  const sessions = Map.groupBy(events, (e) => e.sessionId); // keeps newest-first order
  const lines: Line[] = [];
  let section = "";
  const newest = events.find((e) => e.kind === "saved" || e.kind === "updated")?.id;
  for (const group of sessions.values()) {
    const old = now - group[0].at;
    const label = old < 10 * MINUTE ? "Now" : old < HOUR ? "Last hour" : "Earlier";
    if (label !== section) lines.push({ spans: [[` ${(section = label)}`, BOLD]] });
    lines.push(...card(group, now, newest, agents?.get(group[0].sessionId)));
  }
  return lines;
}

const PROJECT = 12; // width of the log's project column
const column = (text: string) => {
  const t = fit(text, PROJECT);
  return `${t}${" ".repeat(PROJECT - textWidth(t))} `;
};

// All projects: one line per event, with a rule wherever the log crosses into an earlier hour.
function log(events: FeedEvent[], older: number, now: number, width: number): Line[] {
  const lines: Line[] = [];
  let hour: number | undefined;
  for (const e of events) {
    const at = Math.floor(e.at / HOUR);
    if (hour !== undefined && at < hour) {
      const rule = ` ── ${new Date(hour * HOUR).toISOString().slice(11, 16)} UTC `;
      lines.push({ spans: [[rule + "─".repeat(Math.max(0, width - rule.length - 1)), DIM]] });
    }
    hour = at;
    const quiet = e.kind === "prompt" || e.kind === "started" || e.kind === "ended" || e.kind === "deleted";
    lines.push({
      id: e.id,
      spans: [
        [` ${age(now - e.at).padStart(3)} `, DIM],
        [`${GLYPH[e.kind]} ${e.kind.padEnd(8)} `, e.kind === "conflict" ? CORAL : TEAL],
        [column(clean(e.project))],
        [label(e), quiet ? DIM : BOLD],
      ],
    });
  }
  if (older > 0) lines.push({ spans: [] }, { spans: [[`   … ${older} older ${older === 1 ? "event" : "events"}`, DIM]] });
  return lines;
}

// Events in on-screen order, for ↑↓: the log as read, the project feed grouped by session.
export const displayOrder = (events: FeedEvent[], all = false) =>
  (all ? events : [...Map.groupBy(events, (e) => e.sessionId).values()].flat()).map((e) => e.id);

const waiting = (total: number) => `${total} ${total === 1 ? "conflict" : "conflicts"} waiting for judgment`;

// The pinned card for pending conflicts; one line when the pane is too small for it.
function conflictCard(c: Conflict, now: number, width: number, compact: boolean): Line[] {
  if (compact || width < 30) return [{ spans: [[` ◆ ${waiting(c.total)}`, CORAL]] }];
  const inner = width - 6;
  const row = (left: string, right = "", style = DIM): Line => {
    const tail = textWidth(right) <= inner / 2 ? right : "";
    const head = fit(left, inner - (tail ? textWidth(tail) + 2 : 0));
    const gap = " ".repeat(Math.max(0, inner - textWidth(head) - textWidth(tail)));
    return { spans: [[" ┃ ", CORAL], [head, style], [gap], [tail, DIM], [" ┃", CORAL]] };
  };
  const edge = (open: string, title: string, close: string): Line => {
    const text = fit(title, width - 4);
    return { spans: [[` ${open}${text}${"━".repeat(Math.max(0, width - 4 - textWidth(text)))}${close}`, CORAL]] };
  };
  const level = c.confidence === null ? 0 : Math.round(Math.min(1, Math.max(0, c.confidence)) * 10);
  const verdict = [
    clean(c.relation),
    c.confidence === null ? "" : `conf ${c.confidence.toFixed(2)} ${"█".repeat(level)}${"░".repeat(10 - level)}`,
  ].filter(Boolean).join("  ");
  return [
    edge("┏", `━ ◆ ${waiting(c.total)} `, "┓"),
    row(`new  ${clean(c.title)}`, `${clean(c.type)}  ${age(now - c.at)} ago`, BOLD),
    row(`old  ${clean(c.oldTitle)}`, `${clean(c.oldType)}  #${c.oldId}`),
    ...(verdict || c.topic ? [row(`     ${verdict}`, clean(c.topic))] : []),
    ...(c.total > 1 ? [row(`     newest shown, +${c.total - 1} more pending`)] : []),
    row("     Judge it in your agent. This view is read-only."),
    edge("┗", "", "┛"),
  ];
}

// Word wrap by display width, keeping the line's indentation.
function wrapLine(raw: string, width: number): string[] {
  const text = printable(raw.replaceAll("\t", "  ")).trimEnd();
  const out: string[] = [];
  let line = "";
  for (const [token] of text.matchAll(/\s*\S+/g)) {
    if (textWidth(line + token) <= width) line += token;
    else {
      if (line) out.push(line);
      line = "";
      for (const c of out.length ? token.trimStart() : token) {
        if (line && textWidth(line + c) > width) {
          out.push(line);
          line = "";
        }
        line += c;
      }
    }
  }
  return [...out, line];
}

const utc = (ms: number) => `${new Date(ms).toISOString().slice(0, 19).replace("T", " ")} UTC`;

// engram stores no change note, so show the first line the latest revision added (or removed).
function changeLine(d: Detail): Line[] {
  if (!d.previous) return [];
  const lines = (text: string) => text.split("\n").map(clean).filter(Boolean);
  const [before, after] = [lines(d.previous.content), lines(d.body)];
  const added = after.find((l) => !before.includes(l));
  const change = added ?? before.find((l) => !after.includes(l));
  if (!change) return [];
  return [
    { spans: [] },
    { spans: [[`   rev ${d.previous.version} → ${d.revision}`, DIM], [`  ${added ? "+" : "−"} ${change}`, TEAL]] },
  ];
}

const isObservation = (id: string) => id.startsWith("o:") || id.startsWith("c:");

function detailBody(d: Detail, now: number, width: number, agent?: Agent): Line[] {
  const observation = isObservation(d.id);
  const heading = observation ? clean(d.title) || "(untitled)" : d.kind === "prompt" ? "" : `session ${clean(shortSession(d.sessionId))}`;
  const lead: Span = [` ${GLYPH[d.kind]} ${d.kind}  `, TEAL];
  const titles = wrapLine(heading, Math.max(1, width - textWidth(lead[0]) - 1));
  const lines: Line[] = titles.map((t, i) => ({ spans: [i ? [" ".repeat(textWidth(lead[0]))] : lead, [t, BOLD]] }));
  lines.push({ spans: [] });

  type Field = [label: string, value: string];
  const field = ([label, value]: Field): Span[] => [[`${label.padEnd(8)}`, DIM], [value]];
  const row = (a: Field, b?: Field) => {
    if (!b) return lines.push({ spans: [["   "], ...field(a)] });
    const left = textWidth(a[1]) + 8;
    if (3 + Math.max(left, 21) + 8 + textWidth(b[1]) > width) return void (row(a), row(b));
    lines.push({ spans: [["   "], ...field(a), [" ".repeat(Math.max(2, 21 - left))], ...field(b)] });
  };
  const when = (label: string, ms: number, note: string) => {
    if (3 + 8 + utc(ms).length + 2 + textWidth(note) <= width) row([label, `${utc(ms)}  ${note}`]);
    else row([label, utc(ms)]), row(["", note]);
  };
  const session = clean(shortSession(d.sessionId));
  const project: Field = ["project", clean(d.project)];
  if (observation) {
    row(["type", clean(d.type)], ["topic", clean(d.topic) || "-"]);
    row(["scope", clean(d.scope)], project);
    const label = d.kind === "deleted" ? "deleted" : "saved";
    when(label, d.at, `${age(now - d.at)} ago, in session ${session}`);
    if (d.revision > 1 && d.created !== null) when("first", d.created, `revisions 1 → ${d.revision}`);
  } else {
    row(project, ["session", session]);
    if (d.directory) row(["dir", clean(d.directory)]);
    when(d.kind === "prompt" ? "sent" : d.kind, d.at, `${age(now - d.at)} ago`);
  }
  if (agent) row(["agent", `${clean(agent.label)} · ${agent.agent}`]);
  lines.push({ spans: [[` ${"─".repeat(Math.max(0, width - 2))}`, DIM]] }, { spans: [] });
  const text = d.body.trimEnd() || (observation || d.kind === "prompt" ? "(empty)" : "No session summary.");
  for (const raw of text.split(/\r?\n/))
    for (const t of wrapLine(raw, Math.max(1, width - 4))) lines.push({ spans: [[`   ${t}`]] });
  return [...lines, ...changeLine(d)];
}

const keys = (...pairs: [key: string, does: string][]): Line => ({
  spans: pairs.flatMap(([key, does], i): Span[] => [[`${i ? "   " : " "}${key}`, BOLD], [`  ${does}`, DIM]]),
});

function detailLayout(view: View) {
  const { snapshot, error, width, height, now } = view;
  const { detail } = view.open!;
  const header: Line[] = error ? wrap(clean(error), width - 2).map((t): Line => ({ spans: [[` ${t}`, CORAL]] })) : [];
  if (snapshot?.project && snapshot.conflict)
    header.push({ spans: [[` ┄ ◆ ${waiting(snapshot.conflict.total)}`, CORAL]] }, { spans: [[` ${"─".repeat(Math.max(0, width - 2))}`, DIM]] });
  const ref = detail ? (isObservation(detail.id) ? "observation" : detail.kind === "prompt" ? "prompt" : "session") : "";
  const number = detail && ref !== "session" ? ` #${detail.recordId}` : "";
  const rev = detail && ref === "observation" ? `  rev ${detail.revision}` : "";
  const { action } = view.open!;
  if (view.notice) header.push({ spans: [[` ${clean(view.notice.text)}`, view.notice.error ? CORAL : TEAL]] });
  header.push({ spans: [[" ← feed", DIM]], right: [[`${ref}${number}${rev}${detail?.pinned ? "  ★ pinned" : ""}`, DIM]] }, { spans: [] });
  if (action?.step === "pick")
    header.push(
      { spans: [[" Resolve this conflict as:", BOLD]] },
      ...RELATIONS.map(([name, meaning], i): Line => ({ spans: [[` ${i === action.index ? "▸" : " "} ${name.padEnd(15)}`, i === action.index ? BOLD : DIM], [meaning, DIM]] })),
      { spans: [] },
    );
  else if (action)
    header.push({ spans: [[` Record this conflict as ${action.relation}? It is written to engram.`, BOLD]] }, { spans: [] });
  const content = detail
    ? detailBody(detail, now, width, view.agents?.get(detail.sessionId))
    : [{ spans: [[detail === null ? " This record is no longer in engram." : " Reading engram…", DIM] as Span] }];
  return { header, content, room: Math.max(0, height - header.length - 1) };
}

// How far the open detail can scroll.
export function maxScroll(view: View): number {
  const { content, room } = detailLayout(view);
  return Math.max(0, content.length - room);
}

function frame(header: Line[], content: Line[], top: number, room: number, footer: Line, view: View, selected?: string): string[] {
  const visible = content.slice(top, top + room);
  while (visible.length < room) visible.push({ spans: [] });
  return [...header, ...visible, footer]
    .slice(0, view.height)
    .map((l) => paint(l, view.width, l.id !== undefined && l.id === selected));
}

// The projects blocking the sync: enter ignores or restores the selected one.
function blockedScreen(view: View): string[] {
  const { sync, manage, width, height } = view;
  const list = sync?.blocked ?? [];
  const head: Line[] = [{ spans: [[" Sync ", DIM], [sync?.state ?? "off", BOLD], [sync?.ignored ? `  ${sync.ignored} ignored` : "", DIM]] }, { spans: [] }];
  const rows: Line[] = list.length
    ? list.map((b, i): Line => ({ id: String(i), spans: [[` ${b.name}`, b.ignored ? DIM : BOLD]], right: [[`${b.count}  ${b.ignored ? "ignored" : "ignore "}`, b.ignored ? DIM : CORAL]] }))
    : [{ spans: [[" No project blocks the sync.", DIM]] }];
  const footer = keys(["↑↓", "move"], ["enter", "ignore/restore"], ["esc", "back"], ["q", "close"]);
  return frame(head, rows, Math.max(0, (manage?.index ?? 0) + 2 + head.length - height + 1), Math.max(0, height - head.length - 1), footer, view, String(manage?.index ?? 0));
}

export function render(view: View): string[] {
  if (view.manage) return blockedScreen(view);
  if (view.open) {
    const { header, content, room } = detailLayout(view);
    const { detail, action } = view.open;
    const footer = action?.step === "pick"
      ? keys(["↑↓", "choose"], ["enter", "select"], ["esc", "cancel"])
      : action
        ? keys(["y", "confirm"], ["esc", "cancel"])
        : keys(["esc", "back"], ["↑↓", "scroll"], ["[ ]", "prev/next"],
            ...(detail && isObservation(detail.id) ? [["p", detail.pinned ? "unpin" : "pin"] as [string, string]] : []),
            ...(detail?.judgment ? [["r", "resolve"] as [string, string]] : []), ["q", "close"]);
    return frame(header, content, Math.min(view.open.scroll, maxScroll(view)), room, footer, view);
  }
  const { snapshot, error, width, height, now } = view;
  const header: Line[] = [];
  let content: Line[] = [];
  const all = snapshot?.project ? snapshot.all : undefined;
  if (snapshot?.project) {
    const other = all ? clean(all.workspace ?? "") || "this project" : "all projects";
    header.push(
      { spans: [[" scope ", DIM], [clean(snapshot.project), BOLD], [`  a for ${other}`, DIM]] },
      {
        spans: [[all ? " newest first, one line each" : " grouped by session", DIM]],
        right: [
          [`${snapshot.savedToday} saved today`, DIM],
          ...(snapshot.conflict ? [[`  ${snapshot.conflict.total} pending`, CORAL] as Span] : []),
        ],
      },
    );
    content = snapshot.events.length
      ? all ? log(snapshot.events, all.older, now, width) : body(snapshot.events, now, view.agents)
      : [{ spans: [[" No memory activity yet. It appears here as your agents work.", DIM]] }];
  } else if (snapshot) {
    content = [{ spans: [[" No engram project for this workspace yet:", DIM]] }, { spans: [[` ${clean(snapshot.cwd)}`]] }, { spans: [[" Press a for all projects.", DIM]] }];
  } else if (!error) content = [{ spans: [[" Reading engram…", DIM]] }];
  if (error) header.push(...wrap(clean(error), width - 2).map((t): Line => ({ spans: [[` ${t}`, CORAL]] })));
  header.push({ spans: [] });
  if (all) header.push({ spans: [[` age  ${"kind".padEnd(10)}${column("project")}title`, DIM]] });
  else if (snapshot?.project && snapshot.conflict)
    header.push(...conflictCard(snapshot.conflict, now, width, height < 18), { spans: [] });

  const room = Math.max(0, height - header.length - 1);
  const selected = view.selected ?? (snapshot?.project ? snapshot.events[0]?.id : undefined);
  let top = 0;
  if (view.selected !== null) {
    const first = content.findIndex((l) => l.id === selected);
    const last = content.findLastIndex((l) => l.id === selected);
    top = Math.max(0, Math.min(first, last + 2 - room));
  }
  const footer = keys(["↑↓", "move"], ["enter", "open"], ["a", all ? "this project" : "all projects"],
    ...(view.sync?.blocked.length ? [["s", `sync ${view.sync.state}${view.sync.ignored ? `, ${view.sync.ignored} ignored` : ""}`] as [string, string]] : []), ["q", "close"]);
  return frame(header, content, top, room, footer, view, selected);
}

function wrap(text: string, width: number): string[] {
  const chunks = text.match(new RegExp(`.{1,${Math.max(1, width)}}`, "gu")) ?? [];
  return chunks.slice(0, 4);
}
