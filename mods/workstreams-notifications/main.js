import { View, div } from "gpui-kit";
import { v_flex, h_flex, v_virtual_list, VirtualListScrollHandle, Scrollbar } from "gpui-base";
import { props, theme, shared, setShared, run, layout, window, checking } from "herdr";

const HISTORY = "workstreams.notifications";
const RETENTION = 14 * 24 * 60 * 60 * 1000;
const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };
const DAY_HEIGHT = 26, ROW_HEIGHT = 76;

function history(now) {
  return (shared(HISTORY) ?? []).filter(n => n.at >= now - RETENTION).slice(-300);
}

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

function rows(items, now) {
  const result = [];
  let previous = null;
  for (const item of [...items].reverse().sort((a, b) => b.at - a.at)) {
    const day = dayKey(item.at);
    if (day !== previous) result.push({ key: `day:${day}`, label: dayLabel(item.at, now), height: DAY_HEIGHT });
    result.push({ key: `notification:${item.id}`, item, height: ROW_HEIGHT });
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
    this.confirming = false;
    this.minute = Math.floor(Date.now() / 60000);
    this.pruneMinute = this.minute;
    if (!checking()) {
      this.prune();
      cx.timer.every(1000, cx => this.tick(cx));
    }
  }

  prune() {
    const current = shared(HISTORY) ?? [], kept = history(Date.now());
    if (current.length !== kept.length) setShared(HISTORY, kept);
  }

  mark(ids) {
    const current = shared(HISTORY) ?? [];
    if (!current.some(n => !n.read && ids.has(n.id))) return;
    setShared(HISTORY, current.map(n => !n.read && ids.has(n.id) ? { ...n, read: true } : n));
  }

  tick(cx) {
    if (checking()) return;
    const now = Date.now(), minute = Math.floor(now / 60000);
    if (minute !== this.pruneMinute) { this.pruneMinute = minute; this.prune(); }
    const panel = find(layout(), "panel"), body = find(panel, "panel-body"), w = window();
    if (!body || !find(body, "notifications") || w?.visible === false || w?.active === false) return;
    const offset = this.scroll.offset().y, height = this.scroll.viewport_size().height;
    if (height > 0 && (shared(HISTORY) ?? []).some(n => !n.read)) {
      let top = 0;
      const visible = new Set();
      for (const row of rows(history(now), now)) {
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
    if (item.action?.name) run(item.action.name, item.action.args ?? {});
  }

  render(cx) {
    const t = theme(), bare = props()?.bare === true, now = Date.now();
    const items = history(now), entries = rows(items, now);
    const control = (id, label, action) => div().id(id).px(5).py(3).rounded(4).text_size(11).text_color(t.muted)
      .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).on_click(action).child(label);
    return v_flex().id("notifications").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(4).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Notifications"))
        .child(div().flex_1())
        .child(control("notifications-mark-all", "Mark all read", () => this.mark(new Set((shared(HISTORY) ?? []).map(n => n.id)))))
        .when(!this.confirming, el => el.child(control("notifications-clear", "Clear", (_e, cx) => { this.confirming = true; cx.notify(); })))
        .when(this.confirming, el => el.child(control("notifications-cancel", "Cancel", (_e, cx) => { this.confirming = false; cx.notify(); }))
          .child(control("notifications-confirm-clear", "Clear all?", (_e, cx) => { setShared(HISTORY, []); this.confirming = false; cx.notify(); }))))
      .when(!entries.length, el => el.child(div().p(14).text_size(12).text_color(t.dim).child("No notifications")))
      .when(entries.length > 0, el => el.child(div().flex_1().min_h(0).relative()
        .child(v_virtual_list("notifications-list", entries.length, entries.map(row => row.height), i => entries[i].key,
          range => entries.slice(range.start, range.end).map(row => {
            if (!row.item) return div().id(row.key).h(DAY_HEIGHT).px(14).flex().items_center().text_size(11).text_color(t.dim).child(row.label);
            const n = row.item;
            return h_flex().id(row.key).h(ROW_HEIGHT).px(14).gap(8).items_center().cursor_pointer().hover(s => s.bg(t.hover))
              .child(div().size(7).rounded(4).flex_none().bg(t[DOT[n.level] ?? "accent"]))
              .child(v_flex().flex_1().min_w(0).gap(2)
                .child(h_flex().gap(5).items_center()
                  .child(div().flex_1().min_w(0).truncate().font_medium().child(n.title))
                  .child(div().flex_none().text_size(10).text_color(t.dim).child(relative(n.at, now))))
                .when(Boolean(n.body), e => e.child(div().min_w(0).h(32).line_height(16).overflow_hidden().whitespace_normal().text_size(12).text_color(t.muted).child(n.body))))
              .child(div().size(6).rounded(3).flex_none().when(!n.read, e => e.bg(t.blocked)));
          })).size_full().track_scroll(this.scroll).on_item_click(key => this.select(key)))
        .child(Scrollbar.vertical("notifications-list").absolute().inset_0())));
  }
}
