// engram: the live memory feed beside your agents. Read-only.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, exec, home, theme, run, window, layout, props, closeOverlay, nextCommand, checking } from "herdr";
import { loadFeed, sqliteArgs, explain } from "./feed.js";

const VERSION = "v0.1.0";
const COLOR = { observation: "#5fb0ae", session: "#6f9ee0", prompt: "#ab8ad8", conflict: "#ec7b5d" };
const SYNC = { ok: "#82b48c", degraded: "#d9ae5f", failing: "#e0625b" };
const ATTENTION = { border: "#ec7b5d66", bg: "#ec7b5d14" };

const folder = () => spaces().find((s) => s.active)?.folder ?? null;

function blockId(node) {
  if (!node) return null;
  if (node.content?.mod === "engram") return node.id;
  for (const child of [...(node.children ?? []), ...(node.floating ?? [])]) {
    const found = blockId(child);
    if (found) return found;
  }
  return null;
}

function close() {
  if (props()?.overlay) return closeOverlay(props().overlay);
  const id = blockId(layout()?.root ?? layout());
  if (id) run("layout.hide", { id });
}

export default class Engram extends View {
  init(_props, cx) {
    this.all = false;
    this.feed = null;
    this.error = null;
    this.busy = false;
    if (checking()) return;
    // engram has no push. Poll gently, and not at all while the window can't be seen.
    cx.timer.every(3000, (cx) => { if (window()?.visible !== false) this.refresh(cx); });
    this.refresh(cx);
    cx.spawn(async (cx) => {
      for (;;) {
        if (await nextCommand() === "toggle") this.show(!this.all, cx);
        cx.notify();
      }
    });
  }

  show(all, cx) {
    if (this.all === all) return;
    this.all = all;
    this.feed = null;
    cx.notify();
    this.refresh(cx);
  }

  refresh(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      const db = `${home()}/.engram/engram.db`;
      const query = async (sql) => {
        const r = await exec("sqlite3", sqliteArgs(db, sql), { timeout: 5000 });
        if (r.code !== 0) throw new Error(r.stderr || `sqlite3 exited ${r.code}`);
        return r.stdout;
      };
      let all, at, feed = this.feed, error = null;
      try {
        // Read again if the scope or the space moved while sqlite was running.
        do {
          all = this.all;
          at = folder();
          try {
            feed = { ...(await loadFeed(query, { all, folder: at, home: home(), now: Date.now() })), all, folder: at };
            error = null;
          } catch (e) {
            error = explain(String(e?.message ?? e), db);
            // Keep the last good feed, but never one from another scope or folder.
            if (feed && (feed.all !== all || feed.folder !== at)) feed = null;
          }
        } while (all !== this.all || at !== folder());
      } finally {
        this.busy = false;
      }
      // Every redraw repaints the whole window: only when something visible changed.
      if (JSON.stringify([feed, error]) === JSON.stringify([this.feed, this.error])) return;
      this.feed = feed;
      this.error = error;
      cx.notify();
    });
  }

  header(t) {
    const chip = this.all ? "all projects" : this.feed?.project;
    return h_flex().px(14).pt(12).pb(8).gap(8).items_center()
      .child(svg("mods/engram/engram.svg").size(16).text_color(COLOR.observation))
      .child(div().font_semibold().text_size(14).child("engram"))
      .when(Boolean(chip), (el) => el.child(div().min_w(0).truncate().px(7).rounded(6).border(1).border_color(t.border).bg(t.raised).text_size(12).text_color(this.all ? t.foreground : t.muted).child(chip)))
      .child(div().flex_1())
      .child(div().text_size(12).text_color(t.muted).child(VERSION))
      .child(div().id("close").px(4).text_size(15).text_color(t.muted).hover((s) => s.text_color(t.foreground)).on_click(() => close()).child("×"));
  }

  tabs(t) {
    const seg = (id, label, all) => div().id(id).px(8).py(1).text_size(12)
      .text_color(this.all === all ? t.foreground : t.muted)
      .when(this.all === all, (el) => el.bg(t.raised))
      .on_click((_e, cx) => this.show(all, cx))
      .child(label);
    return h_flex().px(14).pb(6).items_center().border_b(1).border_color(t.border)
      .child(div().font_semibold().child("Feed"))
      .child(div().flex_1())
      .child(h_flex().rounded(6).border(1).border_color(t.border).child(seg("scope-project", "Project", false)).child(seg("scope-all", "All", true)));
  }

  attention(t, list) {
    const c = list[0];
    const side = (label, text, color) => h_flex().gap(8).text_size(12.5)
      .child(div().w(26).text_color(t.muted).child(label))
      .child(div().flex_1().min_w(0).truncate().text_color(color).child(text));
    return v_flex().mx(14).mt(12).px(12).py(10).gap(4).rounded(8).border(1).border_color(ATTENTION.border).bg(ATTENTION.bg)
      .child(h_flex().gap(8).items_center()
        .child(div().text_color(COLOR.conflict).child("◆"))
        .child(div().font_semibold().text_size(14).child(`${list.length} ${list.length === 1 ? "conflict" : "conflicts"} waiting for judgment`)))
      .child(side("new", c.title, t.foreground))
      .child(side("old", c.old, t.muted))
      .child(h_flex().gap(8).text_size(12).text_color(t.muted)
        .child(div().text_color(COLOR.conflict).child(c.relation ?? "possible conflict"))
        .when(c.confidence !== null, (el) => el.child(c.confidence.toFixed(2)))
        .when(Boolean(c.topic), (el) => el.child(div().min_w(0).truncate().child(c.topic))));
  }

  counts(t, counts) {
    return h_flex().mx(14).mt(12).mb(4).rounded(8).border(1).border_color(t.border).children(
      Object.entries(counts).map(([label, n], i) => {
        const hot = label === "Conflicts" && n > 0;
        return v_flex().flex_1().items_center().py(5).when(i > 0, (el) => el.border_l(1).border_color(t.border))
          .child(div().text_size(15).text_color(hot ? COLOR.conflict : t.foreground).child(String(n)))
          .child(div().text_size(11.5).text_color(hot ? COLOR.conflict : t.muted).child(label));
      }));
  }

  card(t, e) {
    const color = COLOR[e.kind];
    const dot = div().size(8).mt(5).rounded(e.kind === "session" ? 2 : 4);
    const meta = e.kind === "conflict"
      ? [`${e.relation ?? "conflicts with"}? ${e.old}`, e.confidence === null ? null : e.confidence.toFixed(2)].filter(Boolean)
      : e.meta ?? [];
    return h_flex().gap(9).items_start().px(10).py(8).rounded(7).bg(t.raised).border(1).border_color(e.kind === "conflict" ? ATTENTION.border : t.border)
      .child(e.label === "Updated" ? dot.border(2).border_color(color) : dot.bg(color))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().gap(6)
          .child(div().text_size(12).text_color(color).child(e.label))
          .child(div().flex_1().min_w(0).truncate().when(e.kind === "observation" || e.kind === "conflict", (el) => el.font_semibold()).child(e.title))
          .child(div().text_size(12).text_color(t.muted).child(e.when)))
        .when(meta.length > 0, (el) => el.child(h_flex().gap(10).text_size(12).text_color(t.muted).children(meta.map((m) => div().min_w(0).truncate().child(m)))))
        .when(Boolean(e.snippet), (el) => el.child(div().truncate().text_size(12).text_color(t.muted).child(e.snippet))));
  }

  session(t, s) {
    const dot = div().size(7).rounded(4);
    return v_flex()
      .child(h_flex().px(14).pt(2).pb(6).gap(8).items_center()
        .child(s.live ? dot.bg(COLOR.session) : dot.border(1).border_color(COLOR.session))
        .child(div().font_semibold().child(s.name))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(s.meta))
        .when(s.live, (el) => el.child(div().text_size(12).text_color(SYNC.ok).child("live")))
        .when(this.all, (el) => el.child(div().text_size(12).child(s.project || "no project"))))
      .child(v_flex().ml(21).mr(14).mb(6).pl(12).gap(6).border_l(1).border_color(t.border)
        .children(s.events.map((e) => this.card(t, e)))
        .when(s.more > 0, (el) => el.child(div().text_size(12).text_color(t.muted).child(`${s.more} more in this session`))));
  }

  message(t, text) {
    return div().px(14).py(12).text_size(12).text_color(t.muted).child(text);
  }

  content(t) {
    const list = this.error ? [this.message(t, this.error)] : [];
    if (!this.feed) return list.length ? list : [this.message(t, "Reading engram…")];
    const m = this.feed.model;
    if (!m) return [...list, this.message(t, "No engram project for this space's folder. Choose All to see every project.")];
    if (m.attention.length) list.push(this.attention(t, m.attention));
    list.push(this.counts(t, m.counts));
    if (!m.groups.length) list.push(this.message(t, "No memory activity in the last 24 hours."));
    for (const group of m.groups) {
      list.push(div().px(14).pt(14).pb(6).text_size(11).font_semibold().text_color(t.muted).child(group.label.toUpperCase()));
      list.push(...group.sessions.map((s) => this.session(t, s)));
    }
    if (m.hidden > 0) list.push(this.message(t, `${m.hidden} more sessions today`));
    return list;
  }

  footer(t) {
    const m = this.feed?.model;
    return h_flex().px(14).py(9).gap(8).border_t(1).border_color(t.border).text_size(12).text_color(t.muted)
      .when(Boolean(m?.sync), (el) => el.child(div().text_color(SYNC[m.sync]).child(`Sync ${m.sync}`)))
      .child(div().flex_1())
      .when(Boolean(m), (el) => el.child(m.note));
  }

  render() {
    const t = theme();
    return v_flex().size_full().bg(t.chrome).text_color(t.foreground).text_size(13)
      .child(this.header(t))
      .child(this.tabs(t))
      .child(v_flex().id("engram-body").flex_1().min_h(0).overflow_y_scrollbar().children(this.content(t)))
      .child(this.footer(t));
  }
}
