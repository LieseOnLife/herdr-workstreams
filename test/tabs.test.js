import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { ackToken } from "../mods/workstreams/glance.js";

// As in sidebar.test.js, these describe the native elements and expose their handlers.
const modules = {
  "gpui-kit": `
    export class View {}
    function element() {
      const target = { children: [], handlers: {}, styles: {} };
      const proxy = new Proxy(target, { get(object, key) {
        if (key === 'children') return new Proxy(children => { object.children.push(...children); return proxy; }, { get(_fn, property) { return object.children[property]; } });
        if (key in object) return object[key];
        if (key === 'child') return child => { object.children.push(child); return proxy; };
        if (key === 'when') return (condition, apply) => { if (condition) apply(proxy); return proxy; };
        if (key === 'on_mouse_down' || key === 'on_mouse_up') return (button, handler) => { object.handlers[key + '-' + button] = handler; return proxy; };
        if (String(key).startsWith('on_')) return handler => { object.handlers[key] = handler; return proxy; };
        return (...args) => { if (key === 'id') object.id = args[0]; else object.styles[key] = args; return proxy; };
      } });
      return proxy;
    }
    export const div = element, svg = element, image = element;
    export const PathBuilder = { fill() { const b = { move_to: () => b, line_to: () => b, close: () => b, build: () => ({}) }; return b; } };
    export const Background = { linear_gradient: () => ({}) };
  `,
  "gpui-base": `
    import { div } from 'gpui-kit';
    export const h_flex = div, v_flex = div, Button = { new: () => div() };
    export const ScrollHandle = { new: () => ({ x: 0, width: 0, calls: [], offset() { return { x: this.x }; }, viewport_size() { return { width: this.width }; }, scroll_to_item(i) { this.calls.push(i); } }) };
    export const VirtualListScrollHandle = { new: () => ({ y: 0, height: 0, offset() { return { y: this.y }; }, viewport_size() { return { height: this.height }; } }) };
    export const Scrollbar = { vertical: () => div() };
    export function v_virtual_list(id, count, sizes, key, render) {
      const list = div().id(id); list.count = count; list.key = key; list.renderRows = render; return list;
    }
  `,
  herdr: `
    const state = () => globalThis.__tabsTest;
    export const agents = () => state().agents, spaces = () => state().spaces, panes = () => state().panes, terminals = () => state().terminals;
    export const checking = () => false, props = () => state().props, theme = () => ({ chrome: '#123456', foreground: '#111111', muted: '#333333', blocked: '#ff0000', done: '#00ff00', working: 'blue', ansi1: 'urgent-red', ansi6: 'calm', selected: '#eeeeee' });
    export const window = () => state().window, layout = () => state().layout, layoutOptions = () => ({}), settings = () => ({ zoom: state().zoom });
    export const shared = key => state().shared[key], setShared = (key, value) => { state().shared[key] = value; };
    export const run = (name, args) => state().commands.push({ name, args });
    export const notify = notification => state().notifications.push(notification), focused = () => state().focused;
    export const nextCommand = () => state().nextCommand();
    export const openOverlay = spec => state().overlays.push(spec), closeOverlay = id => state().closed.push(id);
  `,
};
registerHooks({ resolve(specifier, context, next) {
  if (modules[specifier]) return { url: `data:text/javascript,${encodeURIComponent(modules[specifier])}`, shortCircuit: true };
  return next(specifier, context);
} });
const { default: Tabs } = await import("../mods/workstreams-tabs/main.js");
const { default: Notifications } = await import('../mods/workstreams-notifications/main.js');
const { div } = await import("gpui-kit");
globalThis.window = { paint_path: () => div() };
globalThis.localStorage = { getItem: () => null, setItem() {} };

function fixture(tabs) {
  const state = globalThis.__tabsTest = {
    spaces: [{ id: "space", active: true, tabs }], agents: [], panes: [], terminals: [], props: {},
    window: {}, layout: null, shared: { "workspace.panels": [] }, zoom: 1,
    commands: [], overlays: [], closed: [], notifications: [], focused: null, nextCommand: () => new Promise(() => {}), spawned: [],
  };
  const tasks = [];
  const cx = {
    notify() {}, stop_propagation() {}, focus_handle: () => ({ focus() {} }), spawn(task) { state.spawned.push(task(cx)); },
    timer: { every() {}, after(_ms, callback) { const task = { callback, cancel() { this.cancelled = true; } }; tasks.push(task); return task; } },
  };
  const flush = () => { while (tasks.length) { const task = tasks.shift(); if (!task.cancelled) task.callback(cx); } };
  const view = new Tabs();
  view.init({}, cx);
  return { state, view, cx, flush };
}

function find(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const result = find(child, id);
    if (result) return result;
  }
  return null;
}

function dot(node) {
  if (!node || typeof node !== 'object') return null;
  if (node.styles?.size?.[0] === 6) return node.styles.bg?.[0] ?? null;
  for (const child of node.children ?? []) { const found = dot(child); if (found) return found; }
  return null;
}

function measureSlots(root, tabs, cx, width = 100) {
  for (const tab of tabs) find(root, `tab-slot-${tab.id}`).handlers.on_size_change({ width }, cx);
}

test("overflow counts follow measured tabs and both sides open the matching tabs", () => {
  const tabs = ["a", "b", "c", "d"].map(id => ({ id, name: id, named: true, active: id === "c" }));
  const { state, view, cx, flush } = fixture(tabs);
  view.scroll.width = 400;
  let row = view.render(cx);
  measureSlots(row, tabs, cx);
  flush();
  row = view.render(cx);
  assert.equal(find(row, "more-left"), null);
  assert.equal(find(row, "more-right"), null);

  view.scroll.x = 150;
  view.scroll.width = 200;
  find(row, "tab-scroll").handlers.on_size_change({}, cx);
  flush();
  row = view.render(cx);
  const left = find(row, "more-left"), right = find(row, "more-right");
  assert.deepEqual([...left.children], ["‹ 2"]);
  assert.deepEqual([...right.children], ["1 ›"]);
  assert.deepEqual(left.styles.accessibility_label, ["2 more tabs"]);
  assert.deepEqual(right.styles.tooltip, ["1 more"]);
  left.handlers.on_click();
  right.handlers.on_click();
  assert.equal(state.overlays[0].mod, "workstreams-tabs");
  assert.deepEqual(state.overlays.map(overlay => overlay.props.hidden), [["b", "a"], ["d"]]);

  state.props = { ...state.overlays[1].props, overlay: "popup" };
  const menu = new Tabs();
  menu.init({}, cx);
  const popup = menu.render(cx);
  assert.equal(find(popup, "hidden-tab-a"), null);
  find(popup, "hidden-tab-d").handlers.on_click();
  assert.deepEqual(state.closed, ["popup"]);
  assert.deepEqual(state.commands.at(-1), { name: "tab.select", args: { id: "d" } });

  state.props = {};
  view.scroll.x = 0;
  view.scroll.width = 400;
  find(row, "tab-scroll").handlers.on_size_change({}, cx);
  flush();
  row = view.render(cx);
  assert.equal(find(row, "more-left"), null);
  assert.equal(find(row, "more-right"), null);
});

test("overflow counts use logical tab widths at zoom", () => {
  const tabs = ["a", "b", "c", "d"].map(id => ({ id, name: id, named: true, active: id === "b" }));
  const { state, view, cx, flush } = fixture(tabs);
  state.zoom = 2;
  view.scroll.x = 100;
  view.scroll.width = 200;
  let row = view.render(cx);
  measureSlots(row, tabs, cx, 200);
  flush();
  row = view.render(cx);
  assert.deepEqual([...find(row, "more-left").children], ["‹ 1"]);
  assert.deepEqual([...find(row, "more-right").children], ["1 ›"]);
});

test("hidden tab menu retains title stripping, needs-you status, and keyboard selection", () => {
  const tabs = [
    { id: "a", name: "shell", named: false, status: "done", active: true },
    { id: "b", name: "second", named: true, status: "working" },
  ];
  const { state, cx } = fixture(tabs);
  state.panes = [{ tab: "a", terminal: "t1", status: "done", title: "HERDR: Fix the tabs", program: { name: "omp", key: "omp", agent: true } }];
  state.terminals = [{ address: "t1", labels: { "workstreams.glance": "❓ needs an answer" } }];
  state.props = { hidden: ["a", "b"], overlay: "popup" };
  const menu = new Tabs();
  menu.init({}, cx);
  let popup = menu.render(cx);
  const first = find(popup, "hidden-tab-a");
  assert.equal(first.children[1].children[0], "Fix the tabs");
  assert.deepEqual(first.children[2].styles.bg, ["#ff0000"]);
  popup.handlers.on_key_down({ key: "down" }, cx);
  popup = menu.render(cx);
  popup.handlers.on_key_down({ key: "enter" }, cx);
  assert.deepEqual(state.closed, ["popup"]);
  assert.deepEqual(state.commands.at(-1), { name: "tab.select", args: { id: "b" } });
});

test("closed tabs disappear from overflow counts and an empty space clears them", () => {
  const tabs = ["a", "b", "c"].map(id => ({ id, name: id, named: true, active: id === "a" }));
  const { state, view, cx, flush } = fixture(tabs);
  view.scroll.width = 100;
  let row = view.render(cx);
  measureSlots(row, tabs, cx);
  flush();
  row = view.render(cx);
  assert.deepEqual([...find(row, "more-right").children], ["2 ›"]);
  state.spaces[0].tabs = tabs.slice(0, 2);
  row = view.render(cx);
  assert.equal(view.widths.has("c"), false);
  flush();
  row = view.render(cx);
  assert.deepEqual([...find(row, "more-right").children], ["1 ›"]);
  find(row, "tab-scroll").handlers.on_size_change({}, cx);
  const pending = view.measuring;
  assert.ok(pending);
  assert.deepEqual(view.edges, { left: [], right: ["b"] });
  state.spaces[0].tabs = [];
  row = view.render(cx);
  assert.equal(pending.cancelled, true);
  assert.equal(view.measuring, null);
  assert.deepEqual(view.edges, { left: [], right: [] });
  flush();
  row = view.render(cx);
  assert.equal(find(row, "more-left"), null);
  assert.equal(find(row, "more-right"), null);
});

test('tab marks follow checked and done acknowledgements, and return for a new turn', () => {
  const agent = { address: 't', status: 'done', since: 10 }, terminal = { address: 't', labels: { 'workstreams.glance': '❓ Proceed?' } };
  const { state, view, cx } = fixture([{ id: 'tab', name: 'OMP', status: 'done', active: false }]);
  state.agents = [agent]; state.terminals = [terminal];
  state.panes = [{ tab: 'tab', terminal: 't', status: 'done', program: { agent: true, name: 'OMP' } }];
  const marker = () => dot(find(view.render(cx), 'tab-tab'));
  assert.equal(marker(), '#ff0000');
  state.shared['workstreams.acks'] = { t: { kind: 'checked', token: ackToken(agent, terminal) } };
  assert.equal(marker(), 'calm');
  state.shared['workstreams.acks'].t.kind = 'done';
  assert.equal(marker(), null);
  agent.since++;
  assert.equal(marker(), '#ff0000');
  state.shared['workstreams.acks'].t = { kind: 'done', token: ackToken(agent, terminal) };
  terminal.labels['workstreams.glance'] = '❓ Another question?';
  assert.equal(marker(), '#ff0000');
});

test('a checked agent never hides another pane needing attention', () => {
  const agents = [{ address: 'a', status: 'blocked', since: 1 }, { address: 'b', status: 'blocked', since: 2 }];
  const terminals = agents.map(agent => ({ address: agent.address, labels: {} }));
  const { state, view, cx } = fixture([{ id: 'tab', name: 'Tab', status: 'blocked' }]);
  state.agents = agents; state.terminals = terminals;
  state.panes = agents.map(agent => ({ tab: 'tab', terminal: agent.address, status: 'blocked' }));
  state.shared['workstreams.acks'] = { a: { kind: 'checked', token: ackToken(agents[0], terminals[0]) } };
  const marker = () => dot(find(view.render(cx), 'tab-tab'));
  assert.equal(marker(), '#ff0000');
  state.shared['workstreams.acks'].b = { kind: 'done', token: ackToken(agents[1], terminals[1]) };
  assert.equal(marker(), 'calm');
});

test('hidden tabs use the same acknowledgement and urgency marks as the tab bar', () => {
  const agent = { address: 't', status: 'blocked', since: 10 }, terminal = { address: 't', labels: { 'workstreams.glance': '❓ Proceed?' } };
  const { state, view, cx } = fixture([{ id: 'tab', name: 'Tab', status: 'blocked' }]);
  state.agents = [agent]; state.terminals = [terminal]; state.panes = [{ tab: 'tab', terminal: 't', status: 'blocked' }];
  state.props = { hidden: ['tab'], overlay: 'popup' };
  const menu = new Tabs(); menu.init({}, cx);
  const marks = () => [dot(find(view.render(cx), 'tab-tab')), dot(find(menu.render(cx), 'hidden-tab-tab'))];
  assert.deepEqual(marks(), ['#ff0000', '#ff0000']);
  state.shared['workstreams.acks'] = { t: { kind: 'checked', token: ackToken(agent, terminal) } };
  assert.deepEqual(marks(), ['calm', 'calm']);
  state.shared['workstreams.acks'].t.kind = 'done';
  assert.deepEqual(marks(), [null, null]);
  agent.status = 'idle';
  terminal.labels['workstreams.glance'] = '🚨 Needs you now';
  assert.deepEqual(marks(), ['urgent-red', 'urgent-red']);
});

test("Back shows after an agent link jump, returns there from the button or the palette, then hides", async () => {
  const tabs = [{ id: "here", name: "here", named: true, active: false }, { id: "there", name: "there", named: true, active: true }];
  const { state, view, cx } = fixture(tabs);
  state.spaces[0].name = "Pooling: fallback";
  state.panes = [{ pane: "p1", terminal: "t1", tab: "here" }, { pane: "p2", terminal: "t2", tab: "there" }];
  assert.equal(find(view.render(cx), "back"), null);

  const entry = { space: "space", tab: "here", pane: "p1", terminal: "t1", shown: null };
  state.shared["agent-link.back"] = [entry];
  const back = find(view.render(cx), "back");
  assert.deepEqual(back.styles.tooltip, ["Back to Pooling: fallback"]);
  back.handlers.on_click();
  const restore = [
    { name: "space.select", args: { id: "space" } }, { name: "tab.select", args: { id: "here" } },
    { name: "pane.focus", args: { pane: "p1" } }, { name: "terminal.show", args: { pane: "p1" } },
  ];
  assert.deepEqual(state.commands, restore);
  assert.deepEqual(state.shared["agent-link.back"], []);
  assert.equal(find(view.render(cx), "back"), null);

  // The palette entry sends workstreams-tabs.back to the shown copy's nextCommand loop.
  state.commands = [];
  state.shared["agent-link.back"] = [entry];
  let delivered = false;
  state.nextCommand = () => delivered ? new Promise(() => {}) : (delivered = true, Promise.resolve("back"));
  const loop = new Tabs();
  loop.init({}, cx);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(state.commands, restore);
  assert.deepEqual(state.notifications, []);
});

test("after a reload the old build's palette loop stops before it can also go back", async () => {
  const { state, cx } = fixture([{ id: "here", name: "here", named: true, active: true }]);
  state.panes = [{ pane: "p1", terminal: "t1", tab: "here" }];
  const history = [{ space: "space", tab: "here", pane: "p1", terminal: "t1", shown: null }];
  state.shared["agent-link.back"] = history;
  // A retired build's cx throws on its next use.
  const retired = { ...cx, notify() { throw new Error("retired"); }, spawn(task) { state.spawned.push(task(retired).catch(() => {})); } };
  let delivered = false;
  state.nextCommand = () => delivered ? new Promise(() => {}) : (delivered = true, Promise.resolve("back"));
  new Tabs().init({}, retired);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(state.commands, []);
  assert.equal(state.shared["agent-link.back"], history);
});

test('notifications button and unread badge appear even when the enabled panels omit it', () => {
  const { state, view, cx } = fixture([{ id: 'a', name: 'A', active: true }]);
  state.shared['workspace.panels'] = ['files', 'changes'];
  const now = Date.now();
  state.shared['workstreams.notifications'] = [
    { id: '1', at: now, read: false }, { id: '2', at: now, read: false },
    { id: '3', at: now, read: true }, { id: 'old', at: now - 15 * 86400000, read: false },
  ];
  state.layout = { id: 'panel', hidden: true, children: [{ id: 'panel-body', active: 'files' }] };
  const root = view.render(cx), button = find(root, 'panel-notifications');
  assert.ok(button);
  const badge = button.children.find(child => child?.styles?.bg?.[0] === '#ff0000');
  assert.equal(badge?.children[0], '3');
  button.handlers.on_click(null, cx);
  assert.deepEqual(state.commands.slice(-2), [
    { name: 'layout.select', args: { stack: 'panel-body', child: 'notifications' } },
    { name: 'layout.show', args: { id: 'panel' } },
  ]);
  assert.deepEqual(state.shared['workspace.panels'], ['files', 'changes']);
});

test('the bell refreshes retained unread rows on a quick reopen or panel switch', () => {
  const { state, view, cx } = fixture([{ id: 'a', name: 'A', active: true }]);
  state.shared['workspace.panels'] = ['files'];
  state.shared['workstreams.notifications.filter'] = 'unread';
  state.shared['workstreams.notifications'] = [{ id: '1', at: Date.now(), title: 'One', read: false }];
  state.layout = { id: 'panel', children: [{ id: 'panel-body', type: 'stack', active: 'notifications', children: [{ id: 'files' }, { id: 'notifications' }] }] };
  const panel = new Notifications();
  panel.init({}, cx);
  panel.scroll.height = 102;
  panel.render(cx); panel.tick(cx);
  assert.ok(find(panel.render(cx), 'notifications-list'));

  find(view.render(cx), 'panel-notifications').handlers.on_click(null, cx);
  assert.equal(state.shared['workstreams.notifications.opened'], undefined);
  state.layout.hidden = true;
  find(view.render(cx), 'panel-notifications').handlers.on_click(null, cx);
  assert.equal(state.shared['workstreams.notifications.opened'], 1);
  state.layout.hidden = false;
  assert.equal(find(panel.render(cx), 'notifications-list'), null);

  state.shared['workstreams.notifications'].push({ id: '2', at: Date.now(), title: 'Two', read: false });
  panel.render(cx); panel.tick(cx);
  assert.ok(find(panel.render(cx), 'notifications-list'));
  find(view.render(cx), 'panel-files').handlers.on_click(null, cx);
  assert.equal(state.shared['workstreams.notifications.opened'], 1);
  state.layout.children[0].active = 'files';
  find(view.render(cx), 'panel-notifications').handlers.on_click(null, cx);
  assert.equal(state.shared['workstreams.notifications.opened'], 2);
  state.layout.children[0].active = 'notifications';
  assert.equal(find(panel.render(cx), 'notifications-list'), null);
  view.render(cx);
  assert.equal(state.shared['workstreams.notifications.opened'], 2);
});
