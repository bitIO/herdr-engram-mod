// engram: the live memory feed beside your agents. Read-only.
// Roles (props.role): the panel (default, also the dialog); "toggle", the tab-bar button that shows
// or hides the layout's "engram-panel" node.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { spaces, focused, exec, home, theme, run, window, layout, props, closeOverlay, nextCommand, checking, shared, setShared, notify, setBadge, readTextFile } from "herdr";
import { readIgnored, toggleIgnored } from "./ignore.js";
import { loadFeed, loadDetail, loadProject, buildProject, markdown, sqliteArgs, explain, age, projectSwitched } from "./feed.js";
import { watch, WATCH_SQL } from "./watch.js";
import { agentTracker, agentText } from "./agents.js";
import { RELATIONS, setPinned, judge, editObservation, deleteObservation } from "./actions.js";

const PANEL = "engram-panel"; // the layout node the button, the key and × show and hide
const VERSION = "v0.2.0";
const COLOR = { observation: "#5fb0ae", session: "#6f9ee0", prompt: "#ab8ad8", conflict: "#ec7b5d" };
const SYNC = { ok: "#82b48c", degraded: "#d9ae5f", failing: "#e0625b" };
const CUE_MS = 900; // how long the header chip glows after the project changes
const ATTENTION = { border: "#ec7b5d66", bg: "#ec7b5d14" };

const EMPTY = {
  Saved: "No saved memories in the last 24 hours.", Updated: "No updated memories in the last 24 hours.", Prompts: "No prompts in the last 24 hours.",
  Sessions: "No sessions in the last 24 hours.", Conflicts: "No conflicts waiting for judgment.",
};

// What the panel lists: the feed's model, narrowed to the selected type.
const listing = (feed, type) => (type && feed?.filtered ? feed.filtered(type) : feed?.model);

const database = () => `${home()}/.engram/engram.db`;

async function query(sql) {
  const r = await exec("sqlite3", sqliteArgs(database(), sql), { timeout: 5000 });
  if (r.code !== 0) throw new Error(r.stderr || `sqlite3 exited ${r.code}`);
  return r.stdout;
}

// The focused pane's live folder, else the active space's: a space can hold panes of several projects.
const folder = () => focused()?.cwd ?? spaces().find((s) => s.active)?.folder ?? null;

function find(node) {
  if (node?.id === PANEL) return node;
  for (const child of [...(node?.children ?? []), ...(node?.floating ?? [])]) {
    const found = find(child);
    if (found) return found;
  }
  return null;
}

const panel = () => find(layout()?.root ?? layout());

function close() {
  if (props()?.overlay) return closeOverlay(props().overlay);
  run("layout.hide", { id: PANEL });
}

function toggleButton(t) {
  const node = panel(), on = Boolean(node && !node.hidden);
  return h_flex().size_full().pr(10).items_center().bg(t.chrome).border_b(1).border_color(t.border)
    .child(h_flex().id("toggle-engram").h(26).px(8).gap(5).flex_none().items_center().rounded(6).cursor_pointer()
      .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
      .hover((s) => s.bg(t.hover)).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(() => run("layout.toggle", { id: PANEL }))
      .child(svg("mods/engram/engram.svg").size(16).text_color(COLOR.observation))
      .child("engram"));
}

export default class Engram extends View {
  init(_props, cx) {
    this.role = props()?.role ?? "panel";
    this.all = false;
    this.type = null; // the counts-row type the feed is filtered to
    this.feed = null;
    this.agents = agentTracker(exec, readTextFile, home());
    this.cue = false; // the header chip is glowing: the project just changed
    this.error = null;
    this.busy = false;
    this.detail = null; // the opened event
    this.record = undefined; // its memory: undefined while reading, null when gone
    this.recordError = null;
    this.resolving = false; // the relation picker is open
    this.choice = null; // the relation waiting for confirmation
    this.working = false; // a write is in flight
    this.actionError = null;
    this.watching = false;
    this.managing = false; // the blocked-projects list replaces the feed
    this.viewing = null; // the blocked project whose memories replace the list
    this.items = undefined; // its memories: undefined while reading
    this.itemsOf = null; // the project those memories belong to
    this.ptype = null; // the memory type chip it is filtered to
    this.editing = null; // id of the memory in the edit form
    this.confirming = null; // id of the memory waiting for its delete confirmation
    this.title = InputState.new({ placeholder: "Title" });
    this.text = TextareaState.new({ placeholder: "Content", rows: 8 });
    this.badge = undefined; // unset: the app forgets the badge when it quits
    this.sticky = null; // the failing toast this copy posted; never persisted, overlay ids don't outlive the app
    if (checking()) return;
    // Toasts and the Dock badge matter most while the window is hidden, so this one never pauses.
    cx.timer.every(10000, (cx) => this.announce(cx));
    this.announce(cx);
    // The button is always on screen, so it announces even before the hidden panel has ever started.
    if (this.role === "toggle") return;
    // engram has no push. Poll gently, and not at all while the window can't be seen.
    // shortcut: a palette dialog opened while the panel is hidden doesn't poll either; tell dialog from block if that matters.
    cx.timer.every(3000, (cx) => { if (window()?.visible !== false && !panel()?.hidden) this.refresh(cx); });
    this.refresh(cx);
    cx.spawn(async (cx) => {
      for (;;) {
        if (await nextCommand() === "toggle") this.show(!this.all, cx);
        cx.notify();
      }
    });
  }

  announce(cx) {
    if (this.watching) return;
    this.watching = true;
    cx.spawn(async () => {
      try {
        const raw = { ...JSON.parse(await query(WATCH_SQL)), ignored: await readIgnored(readTextFile, home()) };
        // No await from here on: copies share what was announced, so only one of them posts it.
        const { next, toasts, badge } = watch(shared("engram.watch") ?? null, raw, Date.now());
        // Whoever noticed the change, the copy that posted the failing toast retracts it.
        if (this.sticky && next.sync?.state !== "failing") {
          try { closeOverlay(this.sticky); } catch {} // already dismissed
          this.sticky = null;
        }
        const action = panel() ? { name: "layout.show", args: { id: PANEL } } : { name: "mod.open", args: { name: "engram" } };
        for (const { sticky, ...toast } of toasts) {
          const posted = notify({ ...toast, action });
          if (sticky) this.sticky = posted;
        }
        // Writing redraws every mod: only on change.
        if (JSON.stringify(next) !== JSON.stringify(shared("engram.watch"))) setShared("engram.watch", next);
        if (badge !== this.badge) setBadge((this.badge = badge));
      } catch {
        // The feed's own poll reports database trouble; keep the last badge.
      } finally {
        this.watching = false;
      }
    });
  }

  show(all, cx) {
    if (this.all === all) return;
    this.all = all;
    this.feed = null;
    this.detail = null;
    cx.notify();
    this.refresh(cx);
  }

  /** Selecting the selected type again, or null, clears the filter. */
  select(type, cx) {
    this.type = type === this.type ? null : type;
    cx.notify();
  }

  open(event, cx) {
    this.detail = event;
    this.record = undefined;
    this.recordError = null;
    this.resolving = false;
    this.choice = null;
    this.actionError = null;
    cx.notify();
    if (event) this.refresh(cx);
  }

  /** Runs one write against engram's API; the next read shows the result. A failure changes nothing. */
  act(write, cx) {
    if (this.working) return;
    this.working = true;
    this.actionError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await write();
        this.resolving = false;
        this.choice = null;
      } catch (e) {
        this.actionError = String(e?.message ?? e);
      }
      this.working = false;
      cx.notify();
      this.refresh(cx);
    });
  }

  /** Ignoring (or restoring) a blocked project only edits the shared list; engram is untouched. */
  ignore(name, cx) {
    cx.spawn(async (cx) => {
      try { await toggleIgnored(exec, readTextFile, home(), name); } catch (e) { this.error = String(e?.message ?? e); }
      cx.notify();
      this.refresh(cx);
      this.announce(cx);
    });
  }

  /** Opens (or, with null, closes) a blocked project's memories. */
  view(name, cx) {
    this.viewing = name;
    this.items = undefined;
    this.ptype = null;
    this.editing = this.confirming = this.actionError = null;
    cx.notify();
    if (name) this.refresh(cx);
  }

  edit(item, cx) {
    this.title.set_value(item.title ?? "");
    this.text.set_value(item.content ?? "");
    this.editing = item.id;
    this.confirming = this.actionError = null;
    cx.notify();
  }

  save(id, cx) {
    this.act(async () => {
      await editObservation(exec, id, this.viewing, { title: this.title.value(), content: this.text.value() });
      if (this.editing === id) this.editing = null; // a later editor stays open
    }, cx);
  }

  remove(id, cx) {
    this.act(async () => { await deleteObservation(exec, id, this.viewing); if (this.confirming === id) this.confirming = null; }, cx);
  }

  pin(on, cx) { this.act(() => setPinned(exec, this.record.id, on), cx); }

  resolve(cx) { this.act(() => judge(exec, this.detail.key, this.choice), cx); }

  refresh(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      let all, at, detail, feed = this.feed, error = null, record, recordError, items = this.items, itemsOf = this.itemsOf;
      try {
        await this.agents.update(Date.now()); // before the loop: it is cheap, and a failure only drops the attribution
        // Read again if the scope or the space moved while sqlite was running.
        do {
          all = this.all;
          at = folder();
          detail = this.detail;
          try {
            feed = { ...(await loadFeed(query, { all, folder: at, home: home(), now: Date.now(), ignored: await readIgnored(readTextFile, home()) })), all, folder: at };
            error = null;
          } catch (e) {
            error = explain(String(e?.message ?? e), database());
            // Keep the last good feed, but never one from another scope or folder.
            if (feed && (feed.all !== all || feed.folder !== at)) feed = null;
          }
          record = this.record;
          recordError = null;
          if (detail) {
            try {
              record = await loadDetail(query, detail);
            } catch (e) {
              recordError = explain(String(e?.message ?? e), database());
            }
          }
        } while (all !== this.all || at !== folder() || detail !== this.detail);
        const viewed = this.viewing;
        if (viewed) {
          try { items = await loadProject(query, viewed); itemsOf = viewed; } catch (e) { error = explain(String(e?.message ?? e), database()); }
        }
      } finally {
        this.busy = false;
      }
      if (!this.viewing || itemsOf !== this.viewing) items = undefined; // closed, switched, or another project's rows
      // Every redraw repaints the whole window: only when something visible changed.
      // An event opened from one space's feed doesn't belong to another's.
      const moved = Boolean(detail && !all && this.feed && this.feed.folder !== at);
      const seen = (f, agents, ...rest) => JSON.stringify([f, listing(f, this.type), agents, ...rest]);
      const agents = this.agents.snapshot();
      const same = seen(feed, agents, error, record, recordError, items) === seen(this.feed, this.agentsShown, this.error, this.record, this.recordError, this.items);
      this.agentsShown = agents;
      if (!moved && same) return;
      if (projectSwitched(this.feed, feed)) {
        this.cue = true;
        cx.timer.after(CUE_MS, (cx) => { this.cue = false; cx.notify(); });
      }
      this.feed = feed;
      this.error = error;
      this.record = record;
      this.recordError = recordError;
      this.items = items;
      this.itemsOf = items === undefined ? null : itemsOf;
      if (moved) this.detail = null;
      cx.notify();
    });
  }

  // The chip pulses (native loop, so no redraws) while this.cue is set; it is gone from the tree after CUE_MS.
  chip(t, text) {
    const cued = this.cue && !this.all;
    return div().id("project-chip").min_w(0).truncate().px(7).rounded(6).border(1).border_color(cued ? t.accent : t.border).bg(cued ? t.selected : t.raised)
      .text_size(12).text_color(this.all || cued ? t.foreground : t.muted)
      .when(cued, (el) => el.loop("opacity", { from: 1, to: 0.35, period: CUE_MS / 2 })).child(text);
  }

  header(t) {
    const chip = this.all ? "all projects" : this.feed?.project;
    return h_flex().px(14).pt(12).pb(8).gap(8).items_center()
      .child(svg("mods/engram/engram.svg").size(16).text_color(COLOR.observation))
      .child(div().font_semibold().text_size(14).child("engram"))
      .when(Boolean(chip), (el) => el.child(this.chip(t, chip)))
      .child(div().flex_1())
      .child(div().text_size(12).text_color(t.muted).child(VERSION))
      .child(div().id("close").px(4).cursor_pointer().text_size(15).text_color(t.muted).hover((s) => s.text_color(t.foreground)).on_click(() => close()).child("×"));
  }

  tabs(t) {
    const seg = (id, label, all) => div().id(id).px(8).py(1).text_size(12)
      .text_color(this.all === all ? t.foreground : t.muted)
      .when(this.all === all, (el) => el.bg(t.raised))
      .on_click((_e, cx) => this.show(all, cx))
      .child(label);
    return h_flex().px(14).pb(6).items_center().border_b(1).border_color(t.border)
      .child(div().font_semibold().child("Feed"))
      .when(Boolean(this.type), (el) => el.child(div().id("clear-filter").ml(8).px(7).rounded(6).border(1).border_color(t.accent).text_size(12).text_color(t.accent)
        .cursor_pointer().hover((s) => s.bg(t.raised)).role("button").accessibility_label(`Clear the ${this.type} filter`)
        .on_click((_e, cx) => this.select(null, cx)).child(`× ${this.type}`)))
      .child(div().flex_1())
      .child(h_flex().rounded(6).border(1).border_color(t.border).child(seg("scope-project", "Project", false)).child(seg("scope-all", "All", true)));
  }

  attention(t, list) {
    const c = list[0];
    const side = (label, text, color) => h_flex().gap(8).text_size(12.5)
      .child(div().w(26).text_color(t.muted).child(label))
      .child(div().flex_1().min_w(0).truncate().text_color(color).child(text));
    return v_flex().id("attention").cursor_pointer().on_click((_e, cx) => this.open(c, cx))
      .mx(14).mt(12).px(12).py(10).gap(4).rounded(8).border(1).border_color(ATTENTION.border).bg(ATTENTION.bg)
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
        const on = this.type === label;
        const color = (plain) => (hot ? COLOR.conflict : on ? t.accent : plain);
        return v_flex().id(`type-${label}`).flex_1().items_center().py(5).when(i > 0, (el) => el.border_l(1).border_color(t.border))
          .cursor_pointer().hover((s) => s.bg(t.raised)).when(on, (el) => el.bg(t.raised))
          .when(i === 0, (el) => el.rounded_l(7)).when(label === "Conflicts", (el) => el.rounded_r(7))
          .role("button").aria_selected(on).accessibility_label(`Filter by ${label}: ${n}`)
          .on_click((_e, cx) => this.select(label, cx))
          .child(div().text_size(15).text_color(color(t.foreground)).child(String(n)))
          .child(div().text_size(11.5).when(on, (el) => el.font_semibold()).text_color(color(t.muted)).child(label));
      }));
  }

  card(t, e) {
    const color = COLOR[e.kind];
    const dot = div().size(8).mt(5).rounded(e.kind === "session" ? 2 : 4);
    const meta = e.kind === "conflict"
      ? [`${e.relation ?? "conflicts with"}? ${e.old}`, e.confidence === null ? null : e.confidence.toFixed(2)].filter(Boolean)
      : e.meta ?? [];
    return h_flex().id(e.id).cursor_pointer().hover((s) => s.border_color(t.muted)).on_click((_e, cx) => this.open(e, cx))
      .gap(9).items_start().px(10).py(8).rounded(7).bg(t.raised).border(1).border_color(e.kind === "conflict" ? ATTENTION.border : t.border)
      .child(e.label === "Updated" ? dot.border(2).border_color(color) : dot.bg(color))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().gap(6)
          .child(div().text_size(12).text_color(color).child(e.label))
          .child(div().flex_1().min_w(0).truncate().when(e.kind === "observation" || e.kind === "conflict", (el) => el.font_semibold()).child(e.title))
          .child(div().text_size(12).text_color(t.muted).child(e.when)))
        .when(meta.length > 0, (el) => el.child(h_flex().gap(10).text_size(12).text_color(t.muted).children(meta.map((m) => div().min_w(0).truncate().child(m)))))
        .when(Boolean(e.snippet), (el) => el.child(div().truncate().text_size(12).text_color(t.muted).child(e.snippet))))
      .child(div().self_center().text_color(t.muted).child("›"));
  }

  session(t, s) {
    const dot = div().size(7).rounded(4);
    return v_flex()
      .child(h_flex().px(14).pt(2).pb(6).gap(8).items_center()
        .child(s.live ? dot.bg(COLOR.session) : dot.border(1).border_color(COLOR.session))
        .child(div().font_semibold().child(s.name))
        .when(Boolean(this.agents.get(s.id)), (el) => el.child(div().text_size(12).text_color(COLOR.session).child(agentText(this.agents.get(s.id)))))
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

  /** A small icon button with a hover label and an accessibility label. */
  icon(t, id, file, label, onClick, color = t.muted) {
    return div().id(id).p(4).rounded(6).cursor_pointer().hover((s) => s.bg(t.raised)).role("button").accessibility_label(label).tooltip(label)
      .on_click((_e, cx) => onClick(cx)).child(svg(`mods/engram/${file}.svg`).size(14).text_color(color));
  }

  blocked(t, m) {
    const row = (b) => h_flex().id(`blocked-${b.name}`).px(14).py(3).gap(4).items_center()
      .child(div().flex_1().min_w(0).truncate().text_color(b.ignored ? t.muted : t.foreground).child(b.name))
      .child(div().mr(4).text_size(12).text_color(t.muted).child(String(b.count)))
      .child(this.icon(t, `ignore-${b.name}`, b.ignored ? "eye" : "eye-off", `${b.ignored ? "Stop ignoring" : "Ignore"} ${b.name}`, (cx) => this.ignore(b.name, cx)))
      .child(this.icon(t, `view-${b.name}`, "file-text", `View the memories of ${b.name}`, (cx) => this.view(b.name, cx)));
    return [div().px(14).pt(12).pb(6).text_size(12).text_color(t.muted).child("Projects blocking the sync (not enrolled). Ignore or restore them, or view their memories."), ...m.blocked.map(row)];
  }

  /** One memory: its text, or the edit form, or the delete confirmation. */
  memory(t, i) {
    const card = v_flex().id(`memory-${i.id}`).mx(14).mb(8).px(10).py(8).gap(6).rounded(7).bg(t.raised).border(1).border_color(t.border);
    if (this.editing === i.id) {
      return card.child(Input.new(this.title)).child(Textarea.new(this.text).h(150))
        .child(h_flex().gap(6)
          .child(this.button(t, `save-${i.id}`, "Save", (cx) => this.save(i.id, cx), { primary: true, off: this.working }))
          .child(this.button(t, `cancel-${i.id}`, "Cancel", (cx) => { this.editing = this.actionError = null; cx.notify(); }, { off: this.working })));
    }
    return card
      .child(h_flex().gap(4).items_start()
        .child(div().flex_1().min_w(0).font_semibold().child(i.title || "(untitled)"))
        .child(this.icon(t, `edit-${i.id}`, "pencil", `Edit ${i.title}`, (cx) => this.edit(i, cx)))
        .child(this.icon(t, `delete-${i.id}`, "trash", `Delete ${i.title}`, (cx) => { this.confirming = i.id; this.editing = this.actionError = null; cx.notify(); }, COLOR.conflict)))
      .child(div().text_size(12).child(TextView.markdown(`memory-text-${i.id}`, markdown(i.content)).raw_html(false).selectable(true)))
      .when(this.confirming === i.id, (el) => el.child(h_flex().gap(6).items_center().flex_wrap()
        .child(div().text_size(12).text_color(COLOR.conflict).child("Delete this memory? This can't be undone."))
        .child(this.button(t, `confirm-${i.id}`, "Delete", (cx) => this.remove(i.id, cx), { primary: true, off: this.working }))
        .child(this.button(t, `keep-${i.id}`, "Cancel", (cx) => { this.confirming = null; cx.notify(); }, { off: this.working }))));
  }

  /** A blocked project's memories in sections by type, with the type chips on top. */
  project(t) {
    const list = [h_flex().px(14).pt(10).pb(4).gap(8).items_center()
      .child(div().id("back-blocked").cursor_pointer().text_size(12).text_color(t.muted).hover((s) => s.text_color(t.foreground)).role("button")
        .on_click((_e, cx) => this.view(null, cx)).child("‹ Projects"))
      .child(div().flex_1().min_w(0).truncate().font_semibold().child(this.viewing))];
    if (this.error) list.push(this.message(t, this.error));
    if (this.actionError) list.push(div().px(14).pb(6).text_size(12).text_color(COLOR.conflict).child(this.actionError));
    if (!this.items) return [...list, this.message(t, "Reading engram…")];
    if (!this.items.length) return [...list, this.message(t, "No memories in this project.")];
    const m = buildProject(this.items, this.ptype);
    list.push(h_flex().px(14).pb(6).gap(6).flex_wrap().children(m.types.map(({ type, count }) => {
      const on = this.ptype === type;
      return div().id(`ptype-${type}`).px(8).py(1).rounded(6).border(1).border_color(on ? t.accent : t.border).text_size(12).text_color(on ? t.accent : t.muted)
        .cursor_pointer().hover((s) => s.bg(t.raised)).role("button").aria_selected(on).accessibility_label(`Filter by ${type}: ${count}`)
        .on_click((_e, cx) => { this.ptype = on ? null : type; cx.notify(); }).child(`${type} ${count}`);
    })));
    for (const g of m.groups) {
      list.push(div().px(14).pt(8).pb(6).text_size(11).font_semibold().text_color(t.muted).child(`${g.type.toUpperCase()} · ${g.items.length}`), ...g.items.map((i) => this.memory(t, i)));
    }
    return list;
  }

  content(t) {
    const list = this.error ? [this.message(t, this.error)] : [];
    if (!this.feed) return list.length ? list : [this.message(t, "Reading engram…")];
    const m = listing(this.feed, this.type);
    if (this.viewing) return this.project(t);
    if (this.managing && this.feed.model?.blocked.length) return this.blocked(t, this.feed.model);
    if (!m) return [...list, this.message(t, "No engram project for this space's folder. Choose All to see every project.")];
    if (m.attention.length) list.push(this.attention(t, m.attention));
    list.push(this.counts(t, m.counts));
    // With the pinned card up, an empty list under Conflicts is not an empty result.
    if (!m.groups.length && !(this.type && m.attention.length)) list.push(this.message(t, EMPTY[this.type] ?? "No memory activity in the last 24 hours."));
    for (const group of m.groups) {
      list.push(div().px(14).pt(14).pb(6).text_size(11).font_semibold().text_color(t.muted).child(group.label.toUpperCase()));
      list.push(...group.sessions.map((s) => this.session(t, s)));
    }
    if (m.hidden > 0) list.push(this.message(t, `${m.hidden} more sessions today`));
    return list;
  }

  /** Sync and conflict status, pinned above an opened event. */
  status(t) {
    const m = this.feed?.model;
    if (!m) return div();
    const n = m.counts.Conflicts;
    return v_flex()
      .child(h_flex().px(14).pt(9).gap(6).text_size(12).text_color(t.muted)
        .when(Boolean(m.sync), (el) => el.child(div().text_color(SYNC[m.sync]).child(`Sync ${m.sync}`)))
        .when(Boolean(m.pushed), (el) => el.child(`pushed ${m.pushed} ago`))
        .child(div().flex_1())
        .when(m.live > 0, (el) => el.child(div().text_color(COLOR.session).child(`▸ ${m.live} live`))))
      .when(n > 0, (el) => el.child(h_flex().mx(14).mt(10).px(10).py(6).gap(8).rounded(6).border(1).border_color(ATTENTION.border).bg(ATTENTION.bg).text_size(12)
        .child(div().text_color(COLOR.conflict).child("◆"))
        .child(`${n} ${n === 1 ? "conflict" : "conflicts"} waiting for judgment`)));
  }

  button(t, id, label, onClick, { primary = false, off = false } = {}) {
    return div().id(id).px(8).py(2).rounded(6).border(1).border_color(primary ? t.accent : t.border).text_size(12).text_color(primary ? t.accent : t.foreground)
      .when(off, (el) => el.opacity(0.5)).role("button").accessibility_label(label)
      .when(!off, (el) => el.cursor_pointer().hover((s) => s.bg(t.raised)).on_click((_e, cx) => onClick(cx))).child(label);
  }

  /** Pin or unpin a memory, resolve a pending conflict (pick a relation, then confirm). */
  actions(t, d) {
    const out = [];
    const busy = this.working;
    if (d.id !== undefined && !d.deleted) {
      out.push(this.button(t, "pin", d.pinned ? "Unpin" : "Pin", (cx) => this.pin(!d.pinned, cx), { off: busy }));
    }
    if (d.pending) {
      if (this.choice) {
        out.push(div().text_size(12).child(`Mark this conflict as ${this.choice}? engram records the verdict.`),
          this.button(t, "confirm", `Confirm ${this.choice}`, (cx) => this.resolve(cx), { primary: true, off: busy }),
          this.button(t, "cancel", "Cancel", (cx) => { this.choice = null; cx.notify(); }, { off: busy }));
      } else if (this.resolving) {
        out.push(...RELATIONS.map(([r, why]) => this.button(t, `relation-${r}`, r, (cx) => { this.choice = r; cx.notify(); })
          .accessibility_label(`${r}: ${why}`)),
        this.button(t, "cancel", "Cancel", (cx) => { this.resolving = false; cx.notify(); }));
      } else {
        out.push(this.button(t, "resolve", "Resolve…", (cx) => { this.resolving = true; cx.notify(); }, { primary: true }));
      }
    }
    if (!out.length) return [];
    return [h_flex().px(14).pb(10).gap(6).flex_wrap().items_center().children(out),
      ...(this.resolving && !this.choice ? [div().px(14).pb(8).text_size(12).text_color(t.muted).child(RELATIONS.map(([r, why]) => `${r}: ${why}`).join(" · "))] : []),
      ...(this.actionError ? [div().px(14).pb(8).text_size(12).text_color(COLOR.conflict).child(this.actionError)] : [])];
  }

  opened(t) {
    const e = this.detail, d = this.record;
    const back = h_flex().mt(10).px(14).py(8).gap(8).border_t(1).border_color(t.border).text_size(12).text_color(t.muted)
      .child(div().id("back").cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => this.open(null, cx)).child("‹ Feed"))
      .child(div().flex_1())
      .child(d?.ref ?? "");
    const list = this.recordError ? [this.message(t, this.recordError)] : [];
    const body = () => v_flex().id(`engram-detail-${e.id}`).flex_1().min_h(0).overflow_y_scrollbar().children(list);
    if (!d) {
      if (!this.recordError) list.push(this.message(t, d === null ? "This memory is no longer in engram." : "Reading engram…"));
      return [back, body()];
    }
    const row = (label, value) => h_flex().gap(8).items_start()
      .child(div().w(70).text_color(t.muted).child(label))
      .child(div().flex_1().min_w(0).child(value));
    const text = (id, source) => div().px(14).py(12).border_t(1).border_color(t.border)
      .child(TextView.markdown(id, source).raw_html(false).selectable(true));
    const dot = div().size(8).mt(6).rounded(e.kind === "session" ? 2 : 4);
    list.push(h_flex().px(14).pt(4).pb(10).gap(9).items_start()
        .child(e.label === "Updated" ? dot.border(2).border_color(COLOR[e.kind]) : dot.bg(COLOR[e.kind]))
        .child(div().flex_1().min_w(0).text_size(16).font_semibold().child(d.title)),
      v_flex().px(14).pb(12).gap(4).text_size(12)
        .child(row("Event", h_flex().gap(4).child(div().text_color(COLOR[e.kind]).child(e.label)).child(`${age(Date.now() - e.time)} ago`)))
        .children([...d.rows, ...(this.agents.get(e.session ?? e.key) ? [["Agent", agentText(this.agents.get(e.session ?? e.key))]] : [])].map(([label, value]) => row(label, value))),
      ...this.actions(t, d),
      text("engram-content", d.body));
    if (d.other) list.push(div().px(14).pt(10).pb(2).border_t(1).border_color(t.border).font_semibold().child(d.other.label), text("engram-other", d.other.body));
    if (d.revision) list.push(h_flex().mx(14).mb(14).px(10).py(8).gap(8).items_start().rounded(6).border(1).border_color(t.border).text_size(12)
      .child(div().text_color(t.muted).child(d.revision.label))
      .child(div().flex_1().min_w(0).text_color(SYNC.ok).child(d.revision.text)));
    return [back, body()];
  }

  footer(t) {
    const m = this.feed?.model;
    return h_flex().px(14).py(9).gap(8).border_t(1).border_color(t.border).text_size(12).text_color(t.muted)
      .when(Boolean(m?.sync), (el) => el.child(h_flex().id("sync-blocked").gap(5).items_center().text_color(SYNC[m.sync])
        .when(m.blocked.length > 0, (e) => e.cursor_pointer().role("button").accessibility_label("Manage ignored projects").on_click((_e, cx) => { this.managing = !this.managing; cx.notify(); })
          .child(svg("mods/engram/settings.svg").size(12).text_color(SYNC[m.sync])))
        .child(`Sync ${m.sync}${m.ignored ? ` · ${m.ignored} ignored` : ""}`)))
      .child(div().flex_1())
      .when(Boolean(m), (el) => el.child(m.note));
  }

  render() {
    const t = theme();
    if (this.role === "toggle") return toggleButton(t);
    const root = v_flex().size_full().bg(t.chrome).text_color(t.foreground).text_size(13).child(this.header(t));
    if (this.detail) return root.child(this.status(t)).children(this.opened(t));
    return root
      .child(this.tabs(t))
      .child(v_flex().id("engram-body").flex_1().min_h(0).overflow_y_scrollbar().children(this.content(t)))
      .child(this.footer(t));
  }
}
