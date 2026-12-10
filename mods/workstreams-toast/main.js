// Herdr's toast presentation, with a persistent shared notification history.
import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, run, theme, shared, setShared, checking } from "herdr";

const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };
const HISTORY = "workstreams.notifications";
const RETENTION = 14 * 24 * 60 * 60 * 1000;

export default class Toast extends View {
  init() {
    const p = props() ?? {};
    if (checking() || p.title === undefined) return;
    const now = Date.now();
    // Overlay ids restart with Herdr. Keep their deduplication only in this VM session.
    const session = globalThis[Symbol.for("workstreams.toast.session")] ??= {
      id: `${now}-${Math.random().toString(36).slice(2)}`, next: 0, overlays: new Map(),
    };
    for (const [id, at] of session.overlays) {
      if (at >= now - RETENTION) break;
      session.overlays.delete(id);
    }
    if (session.overlays.has(p.overlay)) return;
    const history = (shared(HISTORY) ?? []).filter(n => n.at >= now - RETENTION);
    if (!history.some(n => n.title === p.title && (n.body ?? "") === (p.body ?? "") && now - n.at >= 0 && now - n.at <= 5000)) {
      history.push({ id: `${session.id}-${++session.next}`, at: now, title: p.title, body: p.body ?? "", level: p.level ?? "info", icon: p.icon ?? null, action: p.action ?? null, read: false });
    }
    setShared(HISTORY, history.slice(-300));
    session.overlays.set(p.overlay, now);
  }

  render(cx) {
    const t = theme();
    const p = props() ?? {};
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    const title = login ? `${login[1]} needs a login: run` : p.title ?? "";
    const text = (value) => p.fitHeight
      ? div().child(value)
      : div().truncate().tooltip(value).child(value);
    return h_flex()
      .id("toast")
      .when(p.fitHeight, (el) => el.w_full().min_h(70).flex_none().py(12))
      .when(!p.fitHeight, (el) => el.size_full())
      .px(18)
      .gap(12)
      .items_center()
      .bg(t.popover)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => {
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        closeOverlay(p.overlay);
      })
      .child(p.icon ? image(p.icon).w(18).h(18).flex_none() : div().size(8).rounded(4).flex_none().bg(t[DOT[p.level] ?? "accent"]))
      .child(
        v_flex()
          .flex_1()
          .overflow_hidden()
          .child(text(title).font_semibold().text_size(13).text_color(t.foreground))
          .when(!login && Boolean(p.body), (el) => el.child(div().when(!p.fitHeight, e => e.max_h(32).line_height(16).overflow_hidden().whitespace_normal().tooltip(p.body)).text_size(12).text_color(t.muted).child(p.body)))
          .when(Boolean(login), (el) => el.child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().tooltip(command).text_size(12).text_color(t.muted).child(command))
            .child(div().id("toast-login-copy").flex_none().px(6).py(3).rounded(4).bg(t.raised)
              .text_size(12).text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.hover))
              .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(command); this.copied = true; cx.notify(); })
              .child(this.copied ? "Copied" : "Copy")))),
      );
  }
}
