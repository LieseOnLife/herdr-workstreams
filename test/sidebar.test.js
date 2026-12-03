import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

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
        if (key === 'on_click' || key === 'on_hover' || key === 'on_mouse_move' || key === 'on_window_mouse_move') return handler => { object.handlers[key] = handler; return proxy; };
        if (key === 'on_mouse_down' || key === 'on_window_mouse_up') return (button, handler) => { object.handlers[key === 'on_mouse_down' ? button : key] = handler; return proxy; };
        return (...args) => { if (key === 'id') object.id = args[0]; else object.styles[key] = args; return proxy; };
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
    export const agents = () => state().agents ?? [], appHome = () => '/home/.config/herdr-app', checking = () => false, focused = () => null, home = () => '/home', layout = () => null;
    export const machines = () => state().machines ?? [{ name: null, layout: 'ready' }], panes = () => [], props = () => ({}), spaces = () => state().spaces, terminals = () => state().terminals ?? [];
    export const settings = () => state().settings ?? { zoom: 1 };
    export const theme = () => ({ selected: 'selected', hover: 'hover', accent: 'accent', foreground: 'foreground' }), window = () => ({ active: true });
    export const shared = key => state().shared[key], setShared = (key, value) => { state().shared[key] = value; };
    export const run = (name, args) => state().commands.push({ name, args });
    export const exec = async (...args) => state().exec ? state().exec(...args) : ({ code: 1, stdout: '', stderr: '' }), readTextFile = async () => null, writeTextFile = async () => null;
    export const notify = value => state().notifications.push(value);
    export const hc = async (...args) => state().hc ? state().hc(...args) : ({ code: 1, stdout: '', stderr: '' }), nextCommand = () => {}, setAgentOrder = () => {}, setBadge = () => {}, watchFolder = () => {};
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
const theme = { selected: "selected", hover: "hover", accent: "accent", foreground: "foreground", dim: "dim", raised: "raised" };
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

function renderFixture(view, state, width = 300) {
  state.machines = [];
  view.paneBranches = new Map();
  view.places = {};
  view.repos = {};
  view.movedPulls = {};
  view.glances = {};
  view.width = width;
  return view.render({ notify() {}, spawn() {} });
}

function findElement(node, id) {
  if (!node || typeof node !== 'object') return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = findElement(child, id);
    if (found) return found;
  }
  return null;
}

const cx = { notify() {} };
const press = { position: { x: 110, y: 230 }, local_position: { x: 10, y: 5 }, bounds: { x: 100, y: 225, width: 180, height: 30 } };
const move = (x, y, localX, localY) => ({ position: { x, y }, local_position: { x: localX, y: localY }, pressed_button: 'left' });
const dragTo = move(116, 230, 26, 30);
const over = y => ({ local_position: { x: 10, y }, bounds: { x: 100, y: 200, width: 180, height: 30 } });

test('space and terminal drag previews follow root coordinates only after the threshold', () => {
  const spaces = [{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'a', name: 'P: alpha', machine: null, tabs: [] }];
  const { state, view } = fixture(spaces);
  const group = groupSpaces(spaces, [])[0], entry = treeOrder(group, new Set()).find(item => item.item.space.id === 'a');
  const check = (draw, sourceId, label) => {
    draw().handlers.left(press);
    renderFixture(view, state).handlers.on_window_mouse_move(move(113, 230, 23, 30), cx);
    assert.equal(findElement(renderFixture(view, state), 'drag-preview'), null);
    renderFixture(view, state).handlers.on_window_mouse_move(move(116, 230, 26, 30), cx);
    const root = renderFixture(view, state), ghost = root.children.at(-1);
    assert.equal(ghost.id, 'drag-preview');
    assert.equal(ghost.children[0].children[0], label);
    assert.deepEqual(ghost.styles.left, [16]);
    assert.deepEqual(ghost.styles.top, [25]);
    assert.deepEqual(ghost.styles.w, [180]);
    assert.deepEqual(ghost.styles.h, [30]);
    assert.deepEqual(ghost.handlers, {});
    assert.ok('cursor_grabbing' in root.styles);
    assert.deepEqual(draw().styles.opacity, [0.5]);
    if (sourceId === 'space-a') assert.deepEqual(findElement(root, sourceId).styles.opacity, [0.5]);
    root.handlers.on_window_mouse_move(move(145, 260, 55, 60), cx);
    const moved = findElement(renderFixture(view, state), 'drag-preview');
    assert.deepEqual(moved.styles.left, [45]);
    assert.deepEqual(moved.styles.top, [55]);
    view.cancelDrag(cx);
    assert.equal(findElement(renderFixture(view, state), 'drag-preview'), null);
  };
  check(() => view.spaceRow(entry, group, null, null, theme), 'space-a', 'alpha');
  check(() => view.soloAgentRow({ address: 't1', title: 'π HERDR: Fix it' }, null, theme), 'agent-t1', 'π Fix it');
  check(() => view.shellRow({ terminal: 't2', name: 'Shell', tab: 'tab' }, null, spaces[0], theme), 'terminal-t2', 'Shell');
});

test('the drag preview stays under the pointer at any zoom', () => {
  const spaces = [{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'a', name: 'P: alpha', machine: null, tabs: [] }];
  const { state, view } = fixture(spaces);
  state.settings = { zoom: 2 };
  const group = groupSpaces(spaces, [])[0], entry = treeOrder(group, new Set()).find(item => item.item.space.id === 'a');
  view.spaceRow(entry, group, null, null, theme).handlers.left(press);
  renderFixture(view, state).handlers.on_window_mouse_move(move(116, 230, 26, 30), cx);
  const ghost = findElement(renderFixture(view, state), 'drag-preview');
  assert.deepEqual([ghost.styles.left, ghost.styles.top, ghost.styles.w, ghost.styles.h], [[8], [12.5], [90], [15]]);
});

test('entering a row does not undo the edge zone the pointer is in', () => {
  const spaces = ['P', 'P: a', 'P: b', 'P: c'].map((name, i) => ({ id: String(i), name, machine: null }));
  const { state, view } = fixture(spaces);
  const group = groupSpaces(spaces, [])[0], entries = treeOrder(group, new Set());
  const row = index => view.spaceRow(entries.find(entry => entry.item.space.id === String(index)), group, null, null, theme);
  row(3).handlers.left(press);
  view.dragMove(move(116, 230, 26, 30), cx);
  row(1).handlers.on_mouse_move(over(1), cx);
  row(1).handlers.on_hover(true, cx);
  assert.equal(view.hoveredDrop.place, 'before');
  view.drop(cx);
  assert.deepEqual(state.commands, [{ name: 'space.move', args: { id: '3', index: 2 } }]);
});

test('a sibling that cannot take the space as a child reorders from its middle', () => {
  const spaces = [{ id: 'x', name: 'X', machine: null }, { id: 'xy', name: 'X: y', machine: null }];
  for (const [y, place, moves] of [[13, 'before', []], [17, 'after', [{ name: 'space.move', args: { id: 'x', index: 2 } }]]]) {
    const { state, view } = fixture(spaces);
    state.shared['workstreams.projects'] = { xy: null };
    const group = groupSpaces(spaces, [], { xy: null }).find(item => item.tasks), entries = treeOrder(group, new Set());
    const row = id => view.spaceRow(entries.find(entry => entry.item.space.id === id), group, null, null, theme);
    row('x').handlers.left(press);
    view.dragMove(move(116, 230, 26, 30), cx);
    row('xy').handlers.on_hover(true, cx);
    assert.equal(view.hoveredDrop, null);
    row('xy').handlers.on_mouse_move(over(y), cx);
    assert.equal(view.hoveredDrop.place, place);
    view.drop(cx);
    assert.deepEqual(state.commands, moves);
  }
});

test('sibling edge drops move to the first and last positions without renaming', () => {
  const spaces = ['P', 'P: a', 'P: b', 'P: c'].map((name, i) => ({ id: String(i), name, machine: null }));
  for (const [from, target, y, expected] of [[3, 1, 1, 2], [1, 3, 29, 4], [2, 3, 1, 3], [3, 1, 29, 3]]) {
    const { state, view } = fixture(spaces);
    const group = groupSpaces(spaces, [])[0], entries = treeOrder(group, new Set());
    const row = index => view.spaceRow(entries.find(entry => entry.item.space.id === String(index)), group, null, null, theme);
    row(from).handlers.left(press);
    view.dragMove(move(116, 230, 26, 30), cx);
    row(target).handlers.on_mouse_move(over(y), cx);
    assert.equal(view.hoveredDrop.place, y < 9 ? 'before' : 'after');
    const line = row(target).children.at(-1);
    if (y < 9) { assert.deepEqual(line.styles.h, [2]); assert.deepEqual(line.styles.top, [0]); }
    else assert.notEqual(line?.styles?.h?.[0], 2);
    view.drop(cx);
    assert.deepEqual(state.commands, [{ name: 'space.move', args: { id: String(from), index: expected } }]);
  }
});

test('top-level drops move a project with all its spaces, and a task alone', () => {
  const spaces = [{ id: 'child', name: 'Z: child', machine: null }, { id: 'task', name: 'task', machine: null },
    { id: 'main', name: 'Z', machine: null }, { id: 'other', name: 'other', machine: null }];
  const move = (id, index) => ({ name: 'space.move', args: { id, index } });
  for (const [from, target, y, moves] of [['main', 'task', 1, [move('main', 2), move('child', 2)]], ['task', 'main', 29, [move('task', 3)]],
    ['main', 'other', 29, [move('main', 4), move('child', 4)]]]) {
    const { state, view } = fixture(spaces);
    const groups = groupSpaces(spaces, []);
    const row = id => {
      const group = groups.find(item => item.items.some(member => member.space.id === id));
      const entry = treeOrder(group, new Set()).find(item => item.item.space.id === id);
      return view.spaceRow(entry, group, group.tasks ? null : { name: group.name }, null, theme);
    };
    row(from).handlers.left(press);
    view.dragMove(dragTo, cx);
    row(target).handlers.on_mouse_move(over(y), cx);
    view.drop(cx);
    assert.deepEqual(state.commands, moves);
  }
});

test('a project without a main space drags and takes drops like any top-level row', () => {
  const spaces = [{ id: 'a', name: 'Pooling: a', machine: null, tabs: [] }, { id: 't', name: 'T', machine: null, tabs: [] },
    { id: 'b', name: 'Pooling: b', machine: null, tabs: [] }];
  for (const [source, target, y, moves] of [['project-name-Pooling', 'space-t', 29, [{ name: 'space.move', args: { id: 'a', index: 2 } }]],
    ['space-t', 'project-name-Pooling', 1, [{ name: 'space.move', args: { id: 't', index: 1 } }]]]) {
    const { state, view } = fixture(spaces);
    const root = renderFixture(view, state);
    findElement(root, source).handlers.left(press);
    root.handlers.on_window_mouse_move(dragTo, cx);
    findElement(renderFixture(view, state), target).handlers.on_mouse_move(over(y), cx);
    assert.equal(view.hoveredDrop.place, y < 9 ? 'before' : 'after');
    view.drop(cx);
    assert.deepEqual(state.commands, moves);
  }
});

test('a project header with nothing to drag still folds on the first click after a drag elsewhere', () => {
  const { state, view } = fixture([]);
  view.suppressClick = true;
  const header = view.projectRow({ name: 'Empty', tasks: false, projectNote: null, items: [] }, false, theme);
  header.handlers.left(press);
  header.handlers.on_click();
  assert.deepEqual(state.shared['workstreams.collapsed'], ['Empty']);
  assert.equal(view.drag, undefined);
});

test("an after-drop's line sits below the target's whole block, not between it and its children", () => {
  const spaces = ['Pooling: a', 'Pooling: b', 'T', 'P', 'P: x', 'P: x: deep', 'P: y'].map(name => ({ id: name, name, machine: null, tabs: [] }));
  const lineAfter = (source, target) => {
    const { state, view } = fixture(spaces);
    findElement(renderFixture(view, state), source).handlers.left(press);
    renderFixture(view, state).handlers.on_window_mouse_move(dragTo, cx);
    findElement(renderFixture(view, state), target).handlers.on_mouse_move(over(29), cx);
    const ids = [...findElement(renderFixture(view, state), 'workstream-list').children].map(child => child.id).filter(Boolean);
    assert.equal(ids.filter(id => id === 'drop-line').length, 1);
    return ids[ids.indexOf('drop-line') - 1];
  };
  assert.equal(lineAfter('space-T', 'project-name-Pooling'), 'space-Pooling: b');
  assert.equal(lineAfter('space-T', 'space-P'), 'space-P: y');
  assert.equal(lineAfter('space-P: y', 'space-P: x'), 'space-P: x: deep');
});

test('top-level edge drops reach the first and last space positions', () => {
  const spaces = ['first', 'middle', 'last'].map((name, i) => ({ id: String(i), name, machine: null }));
  for (const [from, target, y, index] of [[2, 0, 1, 1], [0, 2, 29, 3]]) {
    const { state, view } = fixture(spaces);
    const group = groupSpaces(spaces, [])[0], entries = treeOrder(group, new Set());
    const row = id => view.spaceRow(entries.find(entry => entry.item.space.id === String(id)), group, null, null, theme);
    row(from).handlers.left(press);
    view.dragMove(move(116, 230, 26, 30), cx);
    row(target).handlers.on_mouse_move(over(y), cx);
    view.drop(cx);
    assert.deepEqual(state.commands, [{ name: 'space.move', args: { id: String(from), index } }]);
  }
});

test('only siblings offer edge zones; the middle still nests', async () => {
  const spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: a', machine: null },
    { id: 'b', name: 'P: b', machine: null }, { id: 'deep', name: 'P: b: deep', machine: null },
    { id: 'remote', name: 'P: remote', machine: 'remote' }];
  const { state, view } = fixture(spaces);
  const group = groupSpaces(spaces, [])[0], entries = treeOrder(group, new Set());
  const row = id => view.spaceRow(entries.find(entry => entry.item.space.id === id), group, null, null, theme);
  row('a').handlers.left(press);
  view.dragMove(move(116, 230, 26, 30), cx);
  for (const id of ['deep', 'remote']) {
    for (const y of [1, 29]) {
      row(id).handlers.on_mouse_move(over(y), cx);
      assert.equal(view.hoveredDrop.place, 'into');
    }
  }
  row('b').handlers.on_mouse_move(over(15), cx);
  assert.equal(view.hoveredDrop.place, 'into');
  let work;
  view.drop({ notify() {}, spawn(task) { work = task(); } });
  await work;
  assert.deepEqual(state.commands, [{ name: 'space.rename', args: { id: 'a', name: 'P: b: a' } }]);
});

test('nesting one task into another uses the destination task as its project in both layouts', async () => {
  for (const width of [300, 100]) {
    const spaces = [{ id: 'a', name: 'A', machine: null, tabs: [] }, { id: 'b', name: 'B', machine: null, tabs: [] }];
    const { state, view } = fixture(spaces);
    const root = renderFixture(view, state, width);
    findElement(root, 'space-a').handlers.left(press);
    root.handlers.on_window_mouse_move(move(116, 230, 26, 30), cx);
    findElement(root, 'space-b').handlers.on_mouse_move(over(15), cx);
    assert.equal(view.hoveredDrop.place, 'into');
    state.machines = [{ name: null, layout: 'ready' }];
    let work;
    view.drop({ notify() {}, spawn(task) { work = task(); } });
    await work;
    assert.deepEqual(state.commands, [{ name: 'space.rename', args: { id: 'a', name: 'B: A' } }]);
    assert.deepEqual(state.shared['workstreams.projects'], { a: 'B' });
    const renamed = [{ ...spaces[0], name: 'B: A' }, spaces[1]];
    const groups = groupSpaces(renamed, [], state.shared['workstreams.projects']);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].name, 'B');
    const child = treeOrder(groups[0], new Set()).find(entry => entry.item.space.id === 'a');
    assert.equal(child.parent.item.space.id, 'b');
  }
});

test('rendered top-level rows follow anchor space order with empty headers last', () => {
  const spaces = [{ id: 'c', name: 'Z: child', machine: null, tabs: [] }, { id: 't1', name: 'Task z', machine: null, tabs: [] },
    { id: 'z', name: 'Z', machine: null, tabs: [] }, { id: 't2', name: 'Task a', machine: null, tabs: [] },
    { id: 'h', name: 'A: child', machine: null, tabs: [] }];
  const { state, view } = fixture(spaces);
  state.shared['workstreams.promoted'] = { A: 'missing' };
  state.shared['workstreams.prs'] = { one: { project: 'Empty Z' }, two: { project: 'Empty A' } };
  const list = findElement(renderFixture(view, state), 'workstream-list');
  const ids = [];
  for (const row of list.children) if (row.id?.startsWith('space-') || row.id?.startsWith('project-name-')) ids.push(row.id);
  assert.deepEqual(ids, ['space-t1', 'space-z', 'space-c', 'space-t2', 'project-name-A', 'space-h', 'project-name-Empty A', 'project-name-Empty Z']);
  assert.deepEqual(view.sidebarOrder.map(item => item.id), ['t1', 'z', 'c', 't2', 'h']);
});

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

test("an idle agent on a PR's branch hears about each new problem once", async () => {
  const { state, view } = fixture([]);
  const sent = [];
  state.hc = async args => { sent.push(args); return { code: 0, stdout: '', stderr: '' }; };
  const pr = { number: 7, title: 'PR', state: 'OPEN', headRefName: 'topic', url: 'https://github.com/a/b/pull/7', statusCheckRollup: [{ name: 'lint', conclusion: 'FAILURE' }] };
  view.repos = { 'a/b': { repo: 'a/b', listed: true, pulls: [pr], threads: {} } };
  const locations = [{ repo: 'a/b', branch: 'topic', terminal: 't1', space: 's', spaceName: 'S' }];
  const terminals = [{ address: 't1', name: 'OMP' }];
  const jobs = [];
  const context = { notify() {}, spawn(work) { jobs.push(work(context)); } };
  const pass = async (status = 'done') => {
    view.nudgeTried?.clear();
    view.nudgeOwners(locations, [{ address: 't1', status }], terminals, context);
    await Promise.all(jobs.splice(0));
  };
  await pass();
  assert.deepEqual(sent, [['send', '--if', 'idle', 't1', 'Workstreams: a/b#7 (https://github.com/a/b/pull/7) needs attention: check "lint" failed. Please take a look.']]);
  assert.equal(state.notifications.length, 1);
  await pass();
  assert.equal(sent.length, 1, 'the same failure is not repeated');
  pr.statusCheckRollup = [{ name: 'lint', conclusion: 'SUCCESS' }];
  await pass();
  const kept = state.shared['workstreams.nudges']['a/b#7'];
  assert.deepEqual({ ...kept, sent: kept.sent.length }, { failing: [], threads: 0, changes: false, sent: 1 }, "a green PR keeps only this hour's sends");
  pr.statusCheckRollup = [{ name: 'lint', conclusion: 'FAILURE' }];
  await pass('working');
  await pass('blocked');
  assert.equal(sent.length, 1, 'no nudge into a turn or over a question to the person');
  await pass('idle');
  assert.equal(sent.length, 2, 'failing again after passing is news');
  view.repos['a/b'].threads = { 7: 2 };
  state.shared['workstreams.nudges']['a/b#7'].sent = [Date.now(), Date.now(), Date.now()];
  await pass();
  assert.equal(sent.length, 2, 'at most three nudges an hour per PR');
  view.repos['a/b'] = { repo: 'a/b', pulls: [], threads: {}, error: 'gh is down' };
  await pass();
  assert.ok(state.shared['workstreams.nudges']['a/b#7'], 'a failed fetch forgets nothing');
  state.shared['workstreams.nudges']['a/b#7'].sent = [];
  view.repos['a/b'] = { repo: 'a/b', listed: true, threads: {}, pulls: [{ ...pr, statusCheckRollup: [{ name: 'build', conclusion: 'FAILURE' }] }, { ...pr, state: 'MERGED' }] };
  await pass();
  assert.equal(sent.length, 2, 'a PR in both lists counts as merged');
  view.repos['a/b'].pulls = [];
  await pass();
  assert.deepEqual(state.shared['workstreams.nudges'], {}, 'a PR that left the fetched list is forgotten');
});

test("ticket and OpenSpec chips show on the workstream and in the agents' snapshot", () => {
  const spaces = [{ id: 'a', name: 'P: alpha', machine: null, tabs: [] }];
  const { state, view } = fixture(spaces);
  view.notes = [{ path: '/vault/alpha.md', file: 'alpha', spaces: ['P: alpha'], links: [], link: 'https://datadoghq.atlassian.net/browse/CLOUDA-1', openspec: 'dd/x/changes/y/tasks.md' }];
  view.tickets = { 'CLOUDA-1': { at: Date.now(), status: 'In Progress', error: null } };
  state.shared['workstreams.expanded'] = ['space:a'];
  view.specs = { 'dd/x/changes/y': { at: Date.now(), path: '/home/dd/dd/x/changes/y/tasks.md', done: 2, total: 5 } };
  const root = renderFixture(view, state);
  assert.equal(findElement(root, 'ticket-space-a-CLOUDA-1').children[0], 'CLOUDA-1 · In Progress');
  assert.equal(findElement(root, 'spec-space-a-dd/x/changes/y').children[0], '📋 2/5');
  const alpha = JSON.parse(view.snapshot).workstreams.find(item => item.space === 'a');
  assert.deepEqual(alpha.tickets, [
    { kind: 'jira', key: 'CLOUDA-1', url: 'https://datadoghq.atlassian.net/browse/CLOUDA-1', status: 'In Progress' },
    { kind: 'openspec', name: 'y', path: '/home/dd/dd/x/changes/y/tasks.md', done: 2, total: 5 },
  ]);
});

test("an urgent glance outranks needs you, toasts once, and reaches the snapshot", () => {
  const spaces = [{ id: 'a', name: 'P: alpha', machine: null, tabs: [] }, { id: 'b', name: 'P: beta', machine: null, tabs: [] }];
  const { state, view } = fixture(spaces);
  state.agents = [{ address: 't1', space: 'a', status: 'done', title: 'omp' }, { address: 't2', space: 'b', status: 'idle', title: 'omp' }];
  state.terminals = [{ address: 't1', name: 'OMP', labels: { 'workstreams.glance': '🚨 urgent: prod creds expire in 10 min' } },
    { address: 't2', name: 'Pi', labels: { 'workstreams.glance': '❓ Merge?' } }];
  renderFixture(view, state);
  renderFixture(view, state);
  assert.deepEqual(state.notifications.map(item => item.title), ['OMP needs you now']);
  const snapshot = JSON.parse(view.snapshot);
  assert.deepEqual(snapshot.workstreams.map(item => [item.name, item.status, item.agents.map(agent => agent.status)]),
    [['P: alpha', 'urgent', ['urgent']], ['P: beta', 'blocked', ['blocked']]]);
  assert.equal(snapshot.workstreams[0].agents[0].glance, '🚨 urgent: prod creds expire in 10 min');
});
