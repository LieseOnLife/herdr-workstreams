// Herdr's toast presentation, with a persistent shared notification history.
import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, openOverlay, run, theme, shared, setShared, checking, agents, panes, spaces, terminals, settings } from "herdr";

const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };
const HISTORY = "workstreams.notifications";
// Only bounds session overlay bookkeeping, not notification history.
const OVERLAY_RETENTION = 14 * 24 * 60 * 60 * 1000;
const OPEN = "workstreams.toasts.open";
const WIDTH = 340, HEIGHT = 72, INSET = 16, GAP = 8;

// Matches the labels used by the workstreams sidebar and tab bar.
const stripTag = s => s.replace(/^((?:π|[^\p{L}\p{N}])*)\p{Lu}[\p{Lu}\p{N}_-]{1,15}:\s+(?=\S)/u, "$1");
const titleFor = (title, details) => details?.name
  ? title.replace(/^oh-my-pi(?= (?:finished|needs you)\b)/i, details.name)
  : title;

function detailsFor(action) {
  const address = action?.name === "agent.focus" ? action.args?.terminal : null;
  if (!address) return null;
  const allTerminals = terminals();
  const terminal = allTerminals.find(t => t.address === address);
  let root = terminal;
  for (let i = 0; root?.parent && i < 32; i++) {
    const parent = allTerminals.find(t => t.address === root.parent);
    if (!parent || parent === root) break;
    root = parent;
  }
  const allAgents = agents(), allPanes = panes();
  const agent = allAgents.find(a => a.address === address);
  const pane = allPanes.find(p => p.terminal === address);
  if (!terminal && !agent && !pane) return null;
  const owner = agent ?? allAgents.find(a => a.address === root?.address);
  const ownerPane = pane ?? allPanes.find(p => p.terminal === root?.address);
  const tab = owner?.tab ?? ownerPane?.tab;
  const space = spaces().find(s => s.id === owner?.space || (tab && s.tabs?.some(t => t.id === tab)));
  return {
    name: stripTag(terminal?.name || agent?.pane_name || pane?.name || agent?.title || pane?.title || ""),
    glance: String(terminal?.labels?.["workstreams.glance"] ?? "").trim(),
    status: agent?.status ?? pane?.status ?? terminal?.status ?? null,
    workstream: space?.name ?? owner?.space_name ?? "",
    machine: space?.machine ?? (address.includes("/") ? address.split("/", 1)[0] : null),
  };
}

export default class Toast extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if (checking() || p.title === undefined) return;
    if (p.hosted) {
      this.details = p.details;
      cx.timer.after(Math.max(0, p.until - Date.now()), () => this.dismiss());
      return;
    }
    this.details = detailsFor(p.action);
    const now = Date.now();
    // Overlay ids restart with Herdr. Keep their deduplication only in this VM session.
    const session = globalThis[Symbol.for("workstreams.toast.session")] ??= {
      id: `${now}-${Math.random().toString(36).slice(2)}`, next: 0, overlays: new Map(),
    };
    for (const [id, at] of session.overlays) {
      if (at >= now - OVERLAY_RETENTION) break;
      session.overlays.delete(id);
    }
    if (session.overlays.has(p.overlay)) return;
    const history = shared(HISTORY) ?? [];
    if (!history.some(n => n.title === p.title && (n.body ?? "") === (p.body ?? "") && now - n.at >= 0 && now - n.at <= 5000)) {
      const next = history.slice(-999);
      next.push({ id: `${session.id}-${++session.next}`, at: now, title: p.title, body: p.body ?? "", level: p.level ?? "info", icon: p.icon ?? null, action: p.action ?? null, details: this.details, read: false });
      setShared(HISTORY, next);
    }
    session.overlays.set(p.overlay, now);
    const open = (shared(OPEN) ?? []).filter(o => o.session === session.id);
    const used = new Set(open.map(o => o.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    const until = now + (p.timeout ?? (p.level === "error" || p.level === "warning" ? 8000 : 5000)) + 10000;
    let id;
    try {
      const viewport = globalThis.window.viewport_size(), zoom = settings().zoom;
      id = openOverlay({ mod: "workstreams-toast", kind: "window", frame: "none", width: WIDTH, height: HEIGHT,
        at: { x: Math.max(0, viewport.width - (WIDTH + INSET) * zoom), y: Math.max(0, viewport.height - (HEIGHT + INSET + slot * (HEIGHT + GAP)) * zoom) },
        props: { ...p, hosted: true, until, details: this.details } });
    } catch {
      // Herdr's original toast remains visible if the hand-off cannot start.
      return;
    }
    setShared(OPEN, [...open, { id, slot, height: HEIGHT, session: session.id }]);
    closeOverlay(p.overlay);
  }

  dismiss() {
    const p = props() ?? {};
    if (p.hosted) {
      const open = shared(OPEN) ?? [], next = open.filter(o => o.id !== p.overlay);
      if (next.length !== open.length) setShared(OPEN, next);
    }
    closeOverlay(p.overlay);
  }

  async close() {
    const p = props() ?? {};
    if (!p.hosted) return;
    const open = shared(OPEN) ?? [], next = open.filter(o => o.id !== p.overlay);
    if (next.length !== open.length) setShared(OPEN, next);
  }

  render(cx) {
    const t = theme();
    const p = props() ?? {};
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    const details = this.details, title = login ? `${login[1]} needs a login: run` : titleFor(p.title ?? "", details);
    const body = details ? details.glance : p.body;
    const place = details?.workstream ? `${details.workstream}${details.machine ? ` · ${details.machine}` : ""}` : details?.machine ?? "";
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
      .when(p.hosted, el => el.rounded(8).border_1().border_color(t.border).shadow_lg())
      .bg(t.popover)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.dismiss(); })
      .on_click(() => {
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        this.dismiss();
      })
      .child(p.icon ? image(p.icon).w(18).h(18).flex_none() : div().size(8).rounded(4).flex_none().bg(t[DOT[p.level] ?? "accent"]))
      .child(
        v_flex()
          .flex_1()
          .overflow_hidden()
          .child(text(title).font_semibold().text_size(13).text_color(t.foreground))
          .when(!login && Boolean(body), (el) => el.child(div().when(!p.fitHeight, e => e.max_h(details ? 28 : 32).line_height(details ? 14 : 16).overflow_hidden().whitespace_normal().tooltip(body)).text_size(12).text_color(t.muted).child(body)))
          .when(!login && Boolean(place), el => el.child(div().truncate().tooltip(place).text_size(11).text_color(t.dim).child(place)))
          .when(Boolean(login), (el) => el.child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().tooltip(command).text_size(12).text_color(t.muted).child(command))
            .child(div().id("toast-login-copy").flex_none().px(6).py(3).rounded(4).bg(t.raised)
              .text_size(12).text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.hover))
              .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(command); this.copied = true; cx.notify(); })
              .child(this.copied ? "Copied" : "Copy")))),
      );
  }
}
