import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const modules = {
  "gpui-kit": `
    export class View {}
    function element() {
      const target = { children: [], handlers: {} };
      const proxy = new Proxy(target, { get(object, key) {
        if (key === 'children') return new Proxy(children => { object.children.push(...children); return proxy; }, { get(_fn, property) { return object.children[property]; } });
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
    export const machines = () => state().machines ?? [{ name: null, layout: 'ready' }], panes = () => [], props = () => ({}), spaces = () => state().spaces, terminals = () => [];
    export const theme = () => ({ selected: 'selected', hover: 'hover', accent: 'accent', foreground: 'foreground' }), window = () => ({ active: true });
    export const shared = key => state().shared[key], setShared = (key, value) => { state().shared[key] = value; };
    export const run = (name, args) => state().commands.push({ name, args });
    export const exec = async (...args) => state().exec ? state().exec(...args) : ({ code: 1, stdout: '', stderr: '' }), readTextFile = async () => null, writeTextFile = async () => null;
    export const notify = value => state().notifications.push(value);
    export const hc = () => {}, nextCommand = () => {}, setAgentOrder = () => {}, setBadge = () => {}, watchFolder = () => {};
    export const closeOverlay = () => {}, openOverlay = spec => { state().overlays.push(spec); return 'overlay'; };
  `,
};
registerHooks({ resolve(specifier, context, next) {
  if (modules[specifier]) return { url: `data:text/javascript,${encodeURIComponent(modules[specifier])}`, shortCircuit: true };
  return next(specifier, context);
} });

const { default: Workstreams } = await import("../mods/workstreams/main.js");
const { groupSpaces, treeOrder } = await import("../mods/workstreams/registry.js");
const { WorkstreamDialog } = await import("../mods/workstreams/interactions.js");
const { div } = await import("gpui-kit");
const theme = { selected: "selected", hover: "hover", accent: "accent", foreground: "foreground", dim: "dim" };
function fixture(spaces) {
  const state = globalThis.__sidebarTest = { spaces, shared: {}, commands: [], notifications: [], overlays: [] };
  const view = new Workstreams();
  view.notes = [];
  view.dirs = ["/vault"];
  view.dragHandle = { focus() {} };
  view.promoting = new Map();
  view.registryReady = true;
  view.registryBusy = false;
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

test("clicking a folded workstream opens and selects it; leaving it or clicking again changes nothing", () => {
  const { state, view } = fixture([{ id: "p", name: "P", machine: null }, { id: "c", name: "P: child", machine: null }]);
  const group = groupSpaces(state.spaces, [])[0];
  const child = expanded => treeOrder(group, new Set(state.shared["workstreams.collapsed"] ?? []), new Set(expanded)).find(entry => entry.item.space.id === "c");
  assert.equal(child([]).closed, true);
  view.spaceRow(child([]), group, null, null, theme, true).handlers.on_click();
  assert.deepEqual(state.commands, [{ name: "space.select", args: { id: "c" } }]);
  assert.deepEqual(state.shared["workstreams.expanded"], ["space:c"]);
  const open = child(state.shared["workstreams.expanded"]);
  assert.equal(open.closed, false);
  view.spaceRow(open, group, null, null, theme, true).handlers.on_click();
  assert.deepEqual(state.shared["workstreams.expanded"], ["space:c"]);
  assert.equal(state.commands.length, 2);
  view.spaceRow(open, group, null, null, theme, true).children[0].handlers.on_click({}, { stop_propagation() {} });
  assert.deepEqual(state.shared["workstreams.collapsed"], []);
  assert.deepEqual(state.shared["workstreams.expanded"], []);
  assert.equal(child([]).closed, true);
});

test("a row with nothing to fold shows no chevron and clicking it only selects", () => {
  const { state, view } = fixture([{ id: "t", name: "Task", machine: null }]);
  const group = groupSpaces(state.spaces, [])[0], entry = treeOrder(group, new Set())[0];
  const row = view.spaceRow(entry, group, null, null, theme, false);
  assert.equal(row.children[0].handlers.on_click, undefined);
  row.handlers.on_click();
  assert.deepEqual(state.commands, [{ name: "space.select", args: { id: "t" } }]);
  assert.equal(state.shared["workstreams.expanded"], undefined);
});

test("a space's only agent sits under its title and focuses that agent", () => {
  const { state, view } = fixture([{ id: "p", name: "P", machine: null }]);
  view.glances = {};
  const row = view.soloAgentRow({ address: "t1", title: "π Fix it", focused: false, status: "idle" }, null, theme, 1);
  assert.equal(row.id, "agent-t1");
  assert.equal(row.children[0].children[0], "π Fix it");
  row.handlers.on_click();
  assert.deepEqual(state.commands, [{ name: "agent.focus", args: { terminal: "t1" } }]);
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

async function promote(view, state, groups = groupSpaces(state.spaces, view.notes, state.shared['workstreams.projects'], state.shared['workstreams.promoted'])) {
  const jobs = [];
  view.promote(groups, state.spaces, { notify() {}, spawn(work) { jobs.push(work({ notify() {} })); } });
  await Promise.all(jobs);
}

test("promotion runs once and never replaces a main that later leaves", async () => {
  const { state, view } = fixture([{ id: 'a', name: 'P: first', machine: null }, { id: 'b', name: 'P: second', machine: null }]);
  await promote(view, state);
  assert.deepEqual(state.commands.map(command => command.args.name), ['P']);
  assert.deepEqual(state.shared['workstreams.promoted'], { P: 'a' });
  state.spaces[0] = { ...state.spaces[0], name: 'P' };
  await promote(view, state);
  state.spaces = [state.spaces[1]];
  view.promoting.clear();
  await promote(view, state);
  assert.equal(state.commands.length, 1);
});

test("promotion waits for dialogs and never takes another space's name", async () => {
  const { state, view } = fixture([{ id: 'a', name: 'P: child', machine: null }, { id: 'b', name: 'P', machine: null }]);
  state.shared['workstreams.projects'] = { a: 'P', b: null };
  state.shared['workstreams.dialog'] = 'overlay';
  await promote(view, state);
  assert.deepEqual(state.commands, []);
  state.shared['workstreams.dialog'] = null;
  await promote(view, state);
  assert.deepEqual(state.commands, []);
  state.spaces.pop();
  await promote(view, state);
  assert.deepEqual(state.commands.map(command => command.args.name), ['P']);
});

test("a failed promotion reports once and is not retried after restart", async () => {
  const { state, view } = fixture([{ id: 'a', name: 'P: child', machine: null }, { id: 'b', name: 'P: other', machine: null }]);
  let scans = 0;
  state.exec = async () => { scans++; return { code: 2, stdout: '', stderr: 'permission denied' }; };
  await promote(view, state);
  assert.equal(state.notifications.length, 1);
  assert.match(state.notifications[0].body, /permission denied/);
  view.promoting.clear();
  await promote(view, state);
  assert.equal(scans, 1);
  assert.equal(state.notifications.length, 1);
  assert.deepEqual(state.commands, []);
});

test("space drags ignore stale hover targets and non-prefixed descendants", () => {
  const spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'Outside', machine: null }, { id: 'q', name: 'Q', machine: null }];
  const { state, view } = fixture(spaces);
  const group = groupSpaces(spaces, [], { a: 'P' })[0], root = treeOrder(group, new Set())[0];
  const header = view.dropTarget(div(), { key: 'header', group: 'P' });
  const descendant = view.dropTarget(div(), { key: 'child', space: spaces[1], group: 'P' });
  view.drag = { space: spaces[0], node: root, parent: null, moving: false, focus: null };
  header.handlers.on_hover(true, { notify() {} });
  assert.equal(view.hoveredDrop, undefined);
  view.drag.moving = true;
  header.handlers.on_hover(true, { notify() {} });
  descendant.handlers.on_hover(true, { notify() {} });
  assert.equal(view.hoveredDrop, undefined);
  view.hoveredDrop = { key: 'child', space: spaces[1], group: 'P' };
  view.drop({ notify() {}, spawn() { assert.fail('invalid drop spawned a rename'); } });
  assert.deepEqual(state.commands, []);
});

test("combined space menus size the popup to their actual actions", () => {
  const { state, view } = fixture([{ id: 'p', name: 'P', machine: null }]);
  const details = { space: state.spaces[0], inheritedNote: { path: '/vault/note.md' }, project: { name: 'P', note: null } };
  const actions = WorkstreamDialog.prototype.menuItems.call({ menu: 'space', p: details, project: details.project });
  view.openDialog('space', details);
  assert.equal(state.overlays[0].height, Math.min(400, actions.length * 31 + 10));
});

test("destination pickers list project mains first and omit them as separate parents", () => {
  const child = { id: 'c', name: 'Pooling: fallback', machine: null, tabs: [] };
  const main = { id: 'p', name: 'Pooling', machine: null, tabs: [] };
  const task = { id: 't', name: 'Loose task', machine: null, tabs: [] };
  const { state, view } = fixture([child, main, task]);
  view.notes = [{ path: '/vault/project.md', file: '🎱 Account Pooling', type: 'project-index', prefix: 'Pooling', spaces: [], links: [] }];
  view.openDialog('terminal-pick', { terminal: 'terminal' });
  const props = state.overlays[0].props;
  assert.deepEqual(props.workstreams, [
    { space: main, group: '🎱 Account Pooling', main: true, label: '🎱 Account Pooling' },
    { space: child, group: '🎱 Account Pooling' },
    { space: task, group: 'Tasks' },
  ]);
  const pick = kind => {
    const dialog = { p: props, inputFor() {} };
    WorkstreamDialog.prototype.pick.call(dialog, kind, { notify() {} });
    return dialog.choices;
  };
  for (const kind of ['terminal', 'pr-space']) {
    const choices = pick(kind).filter(choice => choice.space);
    assert.deepEqual(choices.map(choice => [choice.space.id, choice.label]), [
      ['p', '🎱 Account Pooling (project)'], ['c', 'Pooling: fallback'], ['t', 'Loose task'],
    ]);
  }
  assert.deepEqual(pick('parent').map(choice => [choice.label, choice.detail]), [
    ['🎱 Account Pooling', 'Project'], ['Pooling: fallback', '🎱 Account Pooling'], ['Loose task', 'Task'],
  ]);
});

test("inherited notes do not duplicate a parent's PRs on children", () => {
  const spaces = [{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'c', name: 'P: child', machine: null, tabs: [] }];
  const { state, view } = fixture(spaces);
  view.notes = [{ path: '/vault/P.md', file: 'P', type: 'project-index', spaces: [], links: ['https://github.com/a/b/pull/7'] }];
  view.registryRevision = undefined;
  view.paneBranches = new Map();
  view.places = {};
  view.repos = { 'a/b': { pulls: [{ number: 7, title: 'PR', state: 'OPEN', headRefName: 'topic', url: 'https://github.com/a/b/pull/7' }], threads: {} } };
  view.movedPulls = {};
  view.width = 300;
  const root = view.render({ notify() {}, spawn() {} });
  const ids = [];
  const visit = node => { if (!node || typeof node !== 'object') return; if (node.id) ids.push(node.id); for (const child of node.children ?? []) visit(child); };
  visit(root);
  assert.ok(ids.includes('pull-p-a/b-7'));
  assert.ok(!ids.includes('pull-c-a/b-7'));
});

test("main row shows links from both its own note and its project note", () => {
  const spaces = [{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'c', name: 'P: child', machine: null, tabs: [] }];
  const { view } = fixture(spaces);
  view.notes = [
    { path: '/vault/main.md', file: 'Main', project: '[[P]]', spaces: ['P'], links: ['https://github.com/a/b/pull/8'] },
    { path: '/vault/P.md', file: 'P', type: 'project-index', spaces: [], links: ['https://github.com/a/b/pull/7'] },
  ];
  view.registryRevision = undefined;
  view.paneBranches = new Map();
  view.places = {};
  view.repos = { 'a/b': { pulls: [
    { number: 7, title: 'Project PR', state: 'OPEN', headRefName: 'project', url: 'https://github.com/a/b/pull/7' },
    { number: 8, title: 'Main PR', state: 'OPEN', headRefName: 'main', url: 'https://github.com/a/b/pull/8' },
  ], threads: {} } };
  view.movedPulls = {};
  view.width = 300;
  const root = view.render({ notify() {}, spawn() {} });
  const ids = [];
  const visit = node => { if (!node || typeof node !== 'object') return; if (node.id) ids.push(node.id); for (const child of node.children ?? []) visit(child); };
  visit(root);
  assert.ok(ids.includes('pull-p-a/b-7'));
  assert.ok(ids.includes('pull-p-a/b-8'));
  assert.ok(!ids.includes('pull-c-a/b-7'));
  assert.ok(!ids.includes('pull-c-a/b-8'));
});
