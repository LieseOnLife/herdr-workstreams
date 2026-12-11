// Herdr's toast presentation, with a persistent shared notification history.
import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, openOverlay, run, notify, theme, shared, setShared, checking, agents, panes, spaces, terminals, settings } from "herdr";

const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };
const HISTORY = "workstreams.notifications";
// Only bounds session overlay bookkeeping, not notification history.
const OVERLAY_RETENTION = 14 * 24 * 60 * 60 * 1000;
const OPEN = "workstreams.toasts.open";
const QUEUE = "workstreams.toasts.queue";
const WIDTH = 340, HEIGHT = 72, INSET = 16, GAP = 8;

function openAction(action) {
  if (action.name !== "workstreams.open-pr-target") { run(action.name, action.args ?? {}); return; }
  const { id, name, machine } = action.args ?? {}, available = spaces();
  const target = available.find(space => space.id === id && (space.machine ?? null) === (machine ?? null))
    ?? available.find(space => space.name === name && (space.machine ?? null) === (machine ?? null));
  if (target) run("space.select", { id: target.id });
  else notify({ title: "Workstream no longer available", body: name ?? "", level: "info" });
}

// Matches the labels used by the workstreams sidebar and tab bar.
const stripTag = s => s.replace(/^((?:π|[^\p{L}\p{N}])*)\p{Lu}[\p{Lu}\p{N}_-]{1,15}:\s+(?=\S)/u, "$1");
const titleFor = (title, details) => details?.name
  ? title.replace(/^oh-my-pi(?= (?:finished|needs you)\b)/i, details.name)
  : title;
const bodyLines = (body, details) => {
  body ??= "";
  const glance = details?.glance ?? "";
  const primary = glance && (!body || body === details?.location) ? glance : body;
  return { primary, glance: glance && glance !== primary ? glance : "" };
};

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
  const tabName = owner?.tab_name ?? space?.tabs?.find(t => t.id === tab)?.name;
  return {
    name: stripTag(terminal?.name || agent?.pane_name || pane?.name || agent?.title || pane?.title || ""),
    glance: String(terminal?.labels?.["workstreams.glance"] ?? "").trim(),
    status: agent?.status ?? pane?.status ?? terminal?.status ?? null,
    workstream: space?.name ?? owner?.space_name ?? "",
    location: (space?.name ?? owner?.space_name) && tabName ? `${space?.name ?? owner.space_name} / ${tabName}` : null,
    machine: space?.machine ?? (address.includes("/") ? address.split("/", 1)[0] : null),
  };
}

function getSession() {
  return globalThis[Symbol.for("workstreams.toast.session")] ??= {
    id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    next: (shared(QUEUE) ?? []).reduce((max, item) => Math.max(max, item.order ?? 0), 0), overlays: new Map(),
  };
}

function adoptQueue(session) {
  const queue = shared(QUEUE) ?? [];
  if (queue.every(item => item.session === session.id)) return queue;
  const adopted = queue.map(item => ({ ...item, session: session.id }));
  setShared(QUEUE, adopted);
  return adopted;
}

function room(viewport, zoom) {
  if (viewport.width < (WIDTH + 2 * INSET) * zoom) return 0;
  return Math.max(0, Math.floor((viewport.height / zoom - 2 * INSET + GAP) / (HEIGHT + GAP)));
}

function position(viewport, zoom, slot) {
  return { x: viewport.width - (WIDTH + INSET) * zoom, y: viewport.height - (HEIGHT + INSET + slot * (HEIGHT + GAP)) * zoom };
}

function overlaps(y, other, viewport, zoom) {
  const otherY = Math.max(0, Math.min(other.at.y, viewport.height - 48));
  return y < otherY + (HEIGHT + GAP) * zoom && otherY < y + (HEIGHT + GAP) * zoom;
}

function available(slot, open, viewport, zoom) {
  const at = position(viewport, zoom, slot);
  return !open.some(other => other.slot === slot || overlaps(at.y, other, viewport, zoom));
}

function inBounds(item, viewport, zoom) {
  const at = item.at;
  return item.slot < room(viewport, zoom) && at.x >= INSET * zoom && at.y >= INSET * zoom
    && at.x + (WIDTH + INSET) * zoom <= viewport.width && at.y + (HEIGHT + INSET) * zoom <= viewport.height;
}

function fits(p, open, viewport, zoom) {
  return inBounds(p, viewport, zoom)
    && !open.some(other => other.id !== p.overlay && other.order < p.item.order
      && inBounds(other, viewport, zoom) && overlaps(p.at.y, other, viewport, zoom));
}

function show(item, slot, session, viewport, zoom) {
  const p = item.props, at = position(viewport, zoom, slot);
  const until = Date.now() + (item.remaining ?? ((p.timeout ?? (p.level === "error" || p.level === "warning" ? 8000 : 5000)) + 10000));
  const id = openOverlay({ mod: "workstreams-toast", kind: "window", frame: "none", width: WIDTH, height: HEIGHT,
    at, props: { ...p, hosted: true, until, details: item.details, session: session.id, item, slot, at } });
  return { id, slot, at, order: item.order, itemId: item.id, session: session.id };
}

function fillQueue() {
  const session = globalThis[Symbol.for("workstreams.toast.session")];
  if (!session) return;
  const queue = (shared(QUEUE) ?? []).filter(item => item.session === session.id);
  if (!queue.length) return;
  const viewport = globalThis.window.viewport_size(), zoom = settings().zoom;
  const open = (shared(OPEN) ?? []).filter(item => item.session === session.id);
  const pending = new Set(open.map(item => item.itemId));
  const waiting = queue.filter(item => !pending.has(item.id));
  let count = 0;
  for (let slot = 0, capacity = room(viewport, zoom); slot < capacity && count < waiting.length; slot++) {
    if (!available(slot, open, viewport, zoom)) continue;
    try { open.push(show(waiting[count], slot, session, viewport, zoom)); }
    catch { break; }
    count++;
  }
  if (count) setShared(OPEN, open);
}

function ensureWorker(session) {
  if (session.worker) return true;
  try {
    session.worker = openOverlay({ mod: "workstreams-toast", kind: "window", frame: "none", at: { x: 0, y: 0 },
      props: { queueWorker: true, session: session.id } });
    return true;
  } catch {
    return false;
  }
}

function removeHosted(id, session) {
  const open = shared(OPEN) ?? [], next = open.filter(item => item.id !== id || item.session !== session);
  if (next.length === open.length) return false;
  setShared(OPEN, next);
  return true;
}

export default class Toast extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if (checking()) return;
    if (p.queueWorker) {
      const session = getSession();
      if (session.worker && session.worker !== p.overlay) { closeOverlay(p.overlay); return; }
      session.worker = p.overlay;
      adoptQueue(session);
      cx.timer.every(250, () => {
        if (globalThis[Symbol.for("workstreams.toast.session")] !== session || session.worker !== p.overlay) return;
        fillQueue();
        if (!(shared(QUEUE) ?? []).some(item => item.session === session.id)) {
          if (session.worker === p.overlay) session.worker = null;
          closeOverlay(p.overlay);
        }
      });
      return;
    }
    if (p.title === undefined) return;
    if (p.hosted) {
      this.details = p.details;
      const session = globalThis[Symbol.for("workstreams.toast.session")];
      if (p.until <= Date.now() || session?.id !== p.session || !(shared(OPEN) ?? []).some(item => item.id === p.overlay && item.session === p.session)) {
        this.dismiss();
        return;
      }
      const queue = shared(QUEUE) ?? [];
      if (queue.some(item => item.id === p.item.id && item.session === session.id)) {
        setShared(QUEUE, queue.filter(item => item.id !== p.item.id || item.session !== session.id));
      }
      cx.timer.after(p.until - Date.now(), () => this.dismiss());
      // Herdr caches renders and a resize alone doesn't invalidate them, so check the fit on a timer.
      cx.timer.every(500, () => {
        if (this.reflowScheduled) return;
        const open = (shared(OPEN) ?? []).filter(item => item.session === p.session);
        if (!fits(p, open, globalThis.window.viewport_size(), settings().zoom)) { this.reflowScheduled = true; this.requeue(); }
      });
      return;
    }
    this.details = detailsFor(p.action);
    const now = Date.now();
    // Overlay ids restart with Herdr. Keep their deduplication only in this VM session.
    const session = getSession();
    for (const [id, at] of session.overlays) {
      if (at >= now - OVERLAY_RETENTION) break;
      session.overlays.delete(id);
    }
    if (session.overlays.has(p.overlay)) return;
    const history = shared(HISTORY) ?? [], order = ++session.next, id = `${session.id}-${order}`;
    if (!history.some(n => n.title === p.title && (n.body ?? "") === (p.body ?? "") && now - n.at >= 0 && now - n.at <= 5000)) {
      const next = history.slice(-999);
      next.push({ id, at: now, title: p.title, body: p.body ?? "", level: p.level ?? "info", icon: p.icon ?? null, action: p.action ?? null, details: this.details, read: false });
      setShared(HISTORY, next);
    }
    session.overlays.set(p.overlay, now);
    const open = (shared(OPEN) ?? []).filter(o => o.session === session.id);
    const queue = adoptQueue(session);
    const viewport = globalThis.window.viewport_size(), zoom = settings().zoom;
    let slot = 0, capacity = room(viewport, zoom);
    while (slot < capacity && !available(slot, open, viewport, zoom)) slot++;
    const item = { id, order, props: p, details: this.details, session: session.id };
    if (queue.length || slot >= capacity) {
      if (!ensureWorker(session)) return;
      setShared(QUEUE, [...queue, item]);
      closeOverlay(p.overlay);
      fillQueue();
      return;
    }
    let entry;
    try { entry = show(item, slot, session, viewport, zoom); }
    catch { return; } // Herdr's original toast remains visible if the hand-off cannot start.
    setShared(OPEN, [...open, entry]);
    closeOverlay(p.overlay);
  }

  dismiss() {
    const p = props() ?? {};
    const removed = p.hosted && removeHosted(p.overlay, p.session);
    closeOverlay(p.overlay);
    if (removed && globalThis[Symbol.for("workstreams.toast.session")]?.id === p.session) fillQueue();
  }

  requeue() {
    const p = props() ?? {}, session = globalThis[Symbol.for("workstreams.toast.session")];
    if (!p.hosted || session?.id !== p.session) return;
    const open = (shared(OPEN) ?? []).filter(item => item.session === session.id);
    if (!open.some(item => item.id === p.overlay) || fits(p, open, globalThis.window.viewport_size(), settings().zoom)) return;
    const remaining = p.until - Date.now();
    if (remaining <= 0) { this.dismiss(); return; }
    if (!ensureWorker(session)) return;
    const queue = adoptQueue(session);
    setShared(QUEUE, [...queue, { ...p.item, remaining, session: session.id }].sort((a, b) => a.order - b.order));
    removeHosted(p.overlay, p.session);
    closeOverlay(p.overlay);
  }

  async close() {
    const p = props() ?? {};
    if (p.queueWorker) {
      const session = globalThis[Symbol.for("workstreams.toast.session")];
      if (session?.worker === p.overlay) {
        session.worker = null;
        if ((shared(QUEUE) ?? []).some(item => item.session === session.id)) ensureWorker(session);
      }
    } else if (p.hosted) {
      removeHosted(p.overlay, p.session);
    }
  }

  render(cx) {
    if (props()?.queueWorker) return div().size(0);
    const t = theme();
    const p = props() ?? {};
    if (p.hosted && !this.reflowScheduled) {
      const open = (shared(OPEN) ?? []).filter(item => item.session === p.session);
      if (!fits(p, open, globalThis.window.viewport_size(), settings().zoom)) {
        this.reflowScheduled = true;
        cx.timer.after(0, () => { this.reflowScheduled = false; this.requeue(); });
      }
    }
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    const details = this.details, title = login ? `${login[1]} needs a login: run` : titleFor(p.title ?? "", details);
    const { primary: body, glance } = bodyLines(p.body, details);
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
        if (p.action?.name) openAction(p.action);
        this.dismiss();
      })
      .child(p.icon ? image(p.icon).w(18).h(18).flex_none() : div().size(8).rounded(4).flex_none().bg(t[DOT[p.level] ?? "accent"]))
      .child(
        v_flex()
          .flex_1()
          .overflow_hidden()
          .child(text(title).font_semibold().text_size(13).text_color(t.foreground))
          .when(!login && Boolean(body), (el) => el.child(div().when(!p.fitHeight, e => e.max_h(details ? 28 : 32).line_height(details ? 14 : 16).overflow_hidden().whitespace_normal().tooltip(body)).text_size(12).text_color(t.muted).child(body)))
          .when(!login && Boolean(glance), el => el.child(div().truncate().tooltip(glance).text_size(11).text_color(t.muted).child(glance)))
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
