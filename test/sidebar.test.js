import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const modules = {
  "gpui-kit": `
    export class View {}
    function element() {
      const target = { children: [], handlers: {} };
      const proxy = new Proxy(target, { get(object, key) {
        if (key in object) return object[key];
        if (key === 'child') return child => { object.children.push(child); return proxy; };
        if (key === 'when') return (condition, apply) => { if (condition) apply(proxy); return proxy; };
        if (key === 'on_click' || key === 'on_hover') return handler => { object.handlers[key] = handler; return proxy; };
        if (key === 'on_mouse_down') return (button, handler) => { object.handlers[button] = handler; return proxy; };
        return (...args) => { if (key === 'id') object.id = args[0]; return proxy; };
      } });
      return proxy;
    }
    export const div = element, svg = element;
  `,
  "gpui-base": `
    import { div } from 'gpui-kit';
    export const v_flex = div, h_flex = div, InputState = {}, Input = {}, Scrollbar = {}, v_virtual_list = () => {}, VirtualListScrollHandle = {};
  `,
  herdr: `
    const state = () => globalThis.__sidebarTest;
    export const agents = () => [], checking = () => false, focused = () => null, home = () => '/home', layout = () => null;
    export const machines = () => [{ name: null, layout: 'ready' }], panes = () => [], props = () => ({}), spaces = () => state().spaces, terminals = () => [];
    export const theme = () => ({ selected: 'selected', hover: 'hover', accent: 'accent', foreground: 'foreground' }), window = () => ({ active: true });
    export const shared = key => state().shared[key], setShared = (key, value) => { state().shared[key] = value; };
    export const run = (name, args) => state().commands.push({ name, args });
    export const exec = async () => ({ code: 1, stdout: '', stderr: '' }), readTextFile = async () => null, writeTextFile = async () => null;
    export const notify = value => state().notifications.push(value);
    export const hc = () => {}, nextCommand = () => {}, setAgentOrder = () => {}, setBadge = () => {}, watchFolder = () => {};
    export const closeOverlay = () => {}, openOverlay = () => 'overlay';
  `,
};
registerHooks({ resolve(specifier, context, next) {
  if (modules[specifier]) return { url: `data:text/javascript,${encodeURIComponent(modules[specifier])}`, shortCircuit: true };
  return next(specifier, context);
} });

const { default: Workstreams } = await import("../mods/workstreams/main.js");
const { groupSpaces, treeOrder } = await import("../mods/workstreams/registry.js");
const theme = { selected: "selected", hover: "hover", accent: "accent", foreground: "foreground", dim: "dim" };
function fixture(spaces) {
  const state = globalThis.__sidebarTest = { spaces, shared: {}, commands: [], notifications: [] };
  const view = new Workstreams();
  view.notes = [];
  view.dirs = ["/vault"];
  view.dragHandle = { focus() {} };
  return { state, view };
}

test("main row selects its space while its chevron folds without selecting", () => {
  const parent = { id: "p", name: "P", machine: null }, child = { id: "c", name: "P: child", machine: null };
  const { state, view } = fixture([parent, child]);
  const group = groupSpaces(state.spaces, [])[0], entry = treeOrder(group, new Set())[0];
  const row = view.spaceRow(entry, group, { name: "P", note: null }, null, theme);
  row.handlers.on_click();
  assert.deepEqual(state.commands, [{ name: "space.select", args: { id: "p" } }]);
  let stopped = 0;
  const cx = { stop_propagation() { stopped++; } };
  row.children[0].handlers.left({}, cx);
  row.children[0].handlers.on_click({}, cx);
  assert.equal(stopped, 2);
  assert.deepEqual(state.shared["workstreams.collapsed"], ["P"]);
  assert.equal(state.commands.length, 1);
});

test("dropping a space onto another renames its subtree into that project", async () => {
  const spaces = [{ id: "p", name: "P", machine: null }, { id: "a", name: "P: a", machine: null },
    { id: "b", name: "P: a: b", machine: null }, { id: "q", name: "Q", machine: null }];
  const { state, view } = fixture(spaces);
  const groups = groupSpaces(spaces, []), sourceGroup = groups.find(group => group.name === "P");
  const source = treeOrder(sourceGroup, new Set()).find(entry => entry.item.space.id === "a");
  view.drag = { space: source.item.space, node: source, parent: source.parent.item.space, moving: true, focus: null };
  view.hoveredDrop = { key: "space:q", space: spaces[3], group: "Q" };
  let work;
  const cx = { notify() {}, spawn(task) { work = task(); } };
  view.drop(cx);
  await work;
  assert.deepEqual(state.commands.map(command => command.args.name), ["Q: a", "Q: a: b"]);
  assert.deepEqual(state.shared["workstreams.projects"], { a: "Q", b: "Q" });
  assert.deepEqual(state.notifications, []);
});
