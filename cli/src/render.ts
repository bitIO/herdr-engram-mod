// Pure ANSI rendering of the feed, following specs/cli.html.
import type { Conflict, FeedEvent, Snapshot } from "./engram.ts";

export type View = {
  snapshot: Snapshot | null;
  error: string | null;
  selected: string | null; // event id; null follows the newest event
  width: number;
  height: number;
  now: number;
};

type Span = [text: string, style?: string];
type Line = { spans: Span[]; right?: Span[]; id?: string };

const BOLD = "1;38;5;255", DIM = "38;5;243", TEAL = "38;5;73", BLUE = "38;5;68", CORAL = "38;5;209";
const GLYPH = { saved: "●", updated: "◐", deleted: "○", prompt: "›", started: "▸", ended: "▪" };
const MINUTE = 60_000, HOUR = 60 * MINUTE;

export function age(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

// Memory text is untrusted: strip escape and control characters before it reaches the terminal.
export const clean = (text: string) =>
  text.replace(/\s+/g, " ").replace(/[\p{Cc}‎‏‪-‮⁦-⁩]/gu, "").trim();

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

function label(e: FeedEvent): string {
  if (e.kind === "prompt") return `"${clean(e.title)}"`;
  if (e.kind === "started") return `in ${clean(e.title.replace(/\/+$/, "").split("/").pop() ?? "") || "/"}`;
  if (e.kind === "ended") return plain(e.title) ? `"${plain(e.title)}"` : "session ended";
  return clean(e.title) || "(untitled)";
}

function card(events: FeedEvent[], now: number, newest: string | undefined): Line[] {
  const { sessionId, sessionStarted: start, sessionEnded: end, at } = events[0];
  const head: Span[] = [[" ┌ ", BLUE], [`session ${clean(shortSession(sessionId))}`, BOLD]];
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

function body(events: FeedEvent[], now: number): Line[] {
  const sessions = Map.groupBy(events, (e) => e.sessionId); // keeps newest-first order
  const lines: Line[] = [];
  let section = "";
  const newest = events.find((e) => e.kind === "saved" || e.kind === "updated")?.id;
  for (const group of sessions.values()) {
    const old = now - group[0].at;
    const label = old < 10 * MINUTE ? "Now" : old < HOUR ? "Last hour" : "Earlier";
    if (label !== section) lines.push({ spans: [[` ${(section = label)}`, BOLD]] });
    lines.push(...card(group, now, newest));
  }
  return lines;
}

// Events in on-screen order, for ↑↓.
export const displayOrder = (events: FeedEvent[]) =>
  [...Map.groupBy(events, (e) => e.sessionId).values()].flat().map((e) => e.id);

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

export function render(view: View): string[] {
  const { snapshot, error, width, height, now } = view;
  const header: Line[] = [];
  let content: Line[] = [];
  if (snapshot?.project) {
    header.push(
      { spans: [[" scope ", DIM], [clean(snapshot.project), BOLD]] },
      {
        spans: [[" grouped by session", DIM]],
        right: [
          [`${snapshot.savedToday} saved today`, DIM],
          ...(snapshot.conflict ? [[`  ${snapshot.conflict.total} pending`, CORAL] as Span] : []),
        ],
      },
    );
    content = snapshot.events.length
      ? body(snapshot.events, now)
      : [{ spans: [[" No memory activity yet. It appears here as your agents work.", DIM]] }];
  } else if (snapshot) {
    content = [{ spans: [[" No engram project for this workspace yet:", DIM]] }, { spans: [[` ${clean(snapshot.cwd)}`]] }];
  } else if (!error) content = [{ spans: [[" Reading engram…", DIM]] }];
  if (error) header.push(...wrap(clean(error), width - 2).map((t): Line => ({ spans: [[` ${t}`, CORAL]] })));
  header.push({ spans: [] });
  if (snapshot?.project && snapshot.conflict)
    header.push(...conflictCard(snapshot.conflict, now, width, height < 18), { spans: [] });

  const room = Math.max(0, height - header.length - 1);
  const selected = view.selected ?? (snapshot?.project ? snapshot.events[0]?.id : undefined);
  let top = 0;
  if (view.selected !== null) {
    const first = content.findIndex((l) => l.id === selected);
    const last = content.findLastIndex((l) => l.id === selected);
    top = Math.max(0, Math.min(first, last + 2 - room));
  }
  const visible = content.slice(top, top + room);
  while (visible.length < room) visible.push({ spans: [] });
  const footer: Line = { spans: [[" ↑↓", BOLD], ["  move   ", DIM], ["q", BOLD], ["  close", DIM]] };
  return [...header, ...visible, footer]
    .slice(0, height)
    .map((l) => paint(l, width, l.id !== undefined && l.id === selected));
}

function wrap(text: string, width: number): string[] {
  const chunks = text.match(new RegExp(`.{1,${Math.max(1, width)}}`, "gu")) ?? [];
  return chunks.slice(0, 4);
}
