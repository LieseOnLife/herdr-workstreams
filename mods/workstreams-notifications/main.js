import { View, div } from "gpui-kit";
import { v_flex, h_flex, v_virtual_list, VirtualListScrollHandle, Scrollbar } from "gpui-base";
import { props, theme, shared, setShared, run, notify, spaces, layout, window, checking } from "herdr";

const HISTORY = "workstreams.notifications";
const FILTER = "workstreams.notifications.filter";
const OPENED = "workstreams.notifications.opened";
const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };
const DAY_HEIGHT = 26, ROW_HEIGHT = 76;

function openAction(action) {
  if (action.name !== "workstreams.open-pr-target") { run(action.name, action.args ?? {}); return; }
  const { id, name, machine } = action.args ?? {}, available = spaces();
  const target = available.find(space => space.id === id && (space.machine ?? null) === (machine ?? null))
    ?? available.find(space => space.name === name && (space.machine ?? null) === (machine ?? null));
  if (target) run("space.select", { id: target.id });
  else notify({ title: "Workstream no longer available", body: name ?? "", level: "info" });
}

const titleFor = n => n.details?.name
  ? n.title.replace(/^oh-my-pi(?= (?:finished|needs you)\b)/i, n.details.name)
  : n.title;
const bodyLines = (body, details) => {
  body ??= "";
  const glance = details?.glance ?? "";
  const primary = glance && (!body || body === details?.location) ? glance : body;
  return { primary, glance: glance && glance !== primary ? glance : "" };
};

function dayKey(at) {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function dayLabel(at, now) {
  const d = new Date(now);
  const today = dayKey(now);
  d.setDate(d.getDate() - 1);
  const key = dayKey(at);
  return key === today ? "Today" : key === dayKey(d.getTime()) ? "Yesterday" : key;
}

function relative(at, now) {
  const minutes = Math.floor(Math.max(0, now - at) / 60000);
  if (!minutes) return "now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function rows(items) {
  const result = [];
  let previous = null;
  for (const item of [...items].reverse().sort((a, b) => b.at - a.at)) {
    const day = dayKey(item.at);
    if (day !== previous) result.push({ key: `day:${day}`, at: item.at, height: DAY_HEIGHT });
    result.push({ key: `notification:${item.id}`, item, height: item.details ? 98 : ROW_HEIGHT });
    previous = day;
  }
  return result;
}

function find(node, id) {
  if (!node || typeof node !== "object" || node.hidden) return null;
  if (node.id === id) return node;
  const selected = node.type === "stack"
    ? (node.children ?? []).find(child => child.id === node.active && !child.hidden) ?? (node.children ?? []).find(child => !child.hidden)
    : null;
  for (const child of node.children ?? []) {
    if (node.type === "stack" && child !== selected) continue;
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

export default class Notifications extends View {
  init(_props, cx) {
    this.scroll = VirtualListScrollHandle.new();
    this.minute = Math.floor(Date.now() / 60000);
    this.seen = new Set();
    this.opened = shared(OPENED) ?? 0;
    if (!checking()) {
      const current = shared(HISTORY) ?? [];
      if (current.length > 1000) setShared(HISTORY, current.slice(-1000));
      cx.timer.every(1000, cx => this.tick(cx));
    }
  }

  list(items) {
    const start = Math.max(0, items.length - 1000), length = items.length - start;
    const filter = shared(FILTER) === "unread" ? "unread" : "all";
    if (this.filter === filter && this.keys?.length === length && this.keys.every((key, i) => key.id === items[start + i].id && key.read === items[start + i].read)) return this.entries;
    const kept = start ? items.slice(start) : items;
    const fresh = this.ids && kept.some(n => !this.ids.has(n.id));
    if (filter !== this.filter || fresh) this.seen.clear();
    else if (filter === "unread" && this.showing && this.ids) {
      for (const n of kept) if (n.read && this.ids.has(n.id) && !this.ids.get(n.id)) this.seen.add(n.id);
    }
    this.filter = filter;
    this.keys = [];
    this.ids = new Map();
    this.unread = 0;
    const selected = filter === "all" ? kept : [];
    for (const n of kept) {
      this.keys.push({ id: n.id, read: n.read });
      this.ids.set(n.id, n.read);
      if (!n.read) this.unread++;
      if (filter === "unread" && (!n.read || this.seen.has(n.id))) selected.push(n);
    }
    this.entries = rows(selected);
    this.heights = this.entries.map(row => row.height);
    return this.entries;
  }

  visibility() {
    const panel = find(layout(), "panel"), body = find(panel, "panel-body");
    const visible = Boolean(body && find(body, "notifications")) && window()?.visible !== false;
    const reopened = visible && this.showing === false;
    const opened = shared(OPENED) ?? 0, signaled = opened !== this.opened;
    this.opened = opened;
    if ((!visible && this.showing !== false) || reopened || signaled) {
      this.seen.clear();
      this.keys = null;
      this.ids = null;
    }
    this.showing = visible;
    return reopened;
  }

  setFilter(filter, cx) {
    if ((shared(FILTER) === "unread" ? "unread" : "all") === filter) return;
    this.seen.clear();
    this.keys = null;
    this.ids = null;
    setShared(FILTER, filter);
    cx?.notify();
  }

  mark(ids) {
    const current = shared(HISTORY) ?? [];
    if (!current.some(n => !n.read && ids.has(n.id))) return;
    if (shared(FILTER) === "unread") {
      for (const n of current) if (!n.read && ids.has(n.id)) this.seen.add(n.id);
    }
    setShared(HISTORY, current.map(n => !n.read && ids.has(n.id) ? { ...n, read: true } : n));
  }

  tick(cx) {
    if (checking()) return;
    const now = Date.now(), minute = Math.floor(now / 60000);
    const items = shared(HISTORY) ?? [];
    const reopened = this.visibility();
    if (!this.showing || window()?.active === false) return;
    if (reopened) cx.notify();
    const offset = this.scroll.offset().y, height = this.scroll.viewport_size().height;
    if (height > 0 && items.some(n => !n.read)) {
      let top = 0;
      const visible = new Set();
      for (const row of this.list(items)) {
        if (row.item && top < offset + height && top + row.height > offset) visible.add(row.item.id);
        top += row.height;
        if (top >= offset + height) break;
      }
      this.mark(visible);
    }
    if (minute !== this.minute) { this.minute = minute; cx.notify(); }
  }

  select(key) {
    const item = (shared(HISTORY) ?? []).find(n => `notification:${n.id}` === key);
    if (!item) return;
    this.mark(new Set([item.id]));
    if (item.action?.name) openAction(item.action);
  }

  render(cx) {
    const t = theme(), bare = props()?.bare === true, now = Date.now();
    this.visibility();
    const entries = this.list(shared(HISTORY) ?? []), filter = this.filter;
    const control = (id, label, action) => div().id(id).px(5).py(3).rounded(4).text_size(11).text_color(t.muted)
      .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).on_click(action).child(label);
    const chip = (key, label) => div().id(`notifications-filter-${key}`).h(22).px(5).flex_none().flex().items_center().rounded(5).text_size(9.5)
      .text_color(key === filter ? t.foreground : t.muted).when(key === filter, el => el.bg(t.selected))
      .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_click((_event, cx) => this.setFilter(key, cx)).child(label);
    return v_flex().id("notifications").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(4).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Notifications"))
        .child(div().flex_1())
        .child(chip("all", "All"))
        .child(chip("unread", `Unread ${this.unread}`))
        .child(control("notifications-mark-all", "Mark all read", () => this.mark(new Set((shared(HISTORY) ?? []).map(n => n.id))))))
      .when(!entries.length, el => el.child(div().p(14).text_size(12).text_color(t.dim)
        .child(filter === "unread" ? "No unread notifications" : "No notifications")
        .when(filter === "unread", e => e.child(div().id("notifications-show-all").cursor_pointer().text_color(t.accent)
          .hover(s => s.text_color(t.foreground)).on_click((_event, cx) => this.setFilter("all", cx)).child("Show all")))))
      .when(entries.length > 0, el => el.child(div().flex_1().min_h(0).relative()
        .child(v_virtual_list("notifications-list", entries.length, this.heights, i => entries[i].key,
          range => entries.slice(range.start, range.end).map(row => {
            if (!row.item) return div().id(row.key).h(DAY_HEIGHT).px(14).flex().items_center().text_size(11).text_color(t.dim).child(dayLabel(row.at, now));
            const n = row.item, { primary: body, glance } = bodyLines(n.body, n.details);
            const place = n.details?.workstream ? `${n.details.workstream}${n.details.machine ? ` · ${n.details.machine}` : ""}` : n.details?.machine ?? "";
            return h_flex().id(row.key).h(row.height).px(14).gap(8).items_center().cursor_pointer().hover(s => s.bg(t.hover))
              .child(div().size(7).rounded(4).flex_none().bg(t[DOT[n.level] ?? "accent"]))
              .child(v_flex().flex_1().min_w(0).gap(2)
                .child(h_flex().gap(5).items_center()
                  .child(div().flex_1().min_w(0).truncate().font_medium().child(titleFor(n)))
                  .child(div().flex_none().text_size(10).text_color(t.dim).child(relative(n.at, now))))
                .when(Boolean(body), e => e.child(div().min_w(0).h(32).line_height(16).overflow_hidden().whitespace_normal().tooltip(body).text_size(12).text_color(t.muted).child(body)))
                .when(Boolean(glance), e => e.child(div().truncate().tooltip(glance).text_size(11).text_color(t.muted).child(glance)))
                .when(Boolean(place), e => e.child(div().truncate().tooltip(place).text_size(11).text_color(t.dim).child(place))))
              .child(div().size(6).rounded(3).flex_none().when(!n.read, e => e.bg(t.blocked)));
          })).size_full().track_scroll(this.scroll).on_item_click(key => this.select(key)))
        .child(Scrollbar.vertical("notifications-list").absolute().inset_0())));
  }
}
