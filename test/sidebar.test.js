import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main as cliMain, tidy } from '../bin/herdr-workstreams.mjs';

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
        if (key === 'on_click' || key === 'on_key_down' || key === 'on_hover' || key === 'on_mouse_move' || key === 'on_window_mouse_move' || key === 'on_item_click') return handler => { object.handlers[key] = handler; return proxy; };
        if (key === 'on_mouse_down' || key === 'on_window_mouse_up') return (button, handler) => { object.handlers[key === 'on_mouse_down' ? button : key] = handler; return proxy; };
        return (...args) => { if (key === 'id') object.id = args[0]; else object.styles[key] = args; return proxy; };
      } });
      return proxy;
    }
    export const div = element, svg = element;
  `,
  "gpui-base": `
    import { div } from 'gpui-kit';
    export const v_flex = div, h_flex = div, InputState = {}, Input = { new: div }, Scrollbar = { vertical: div }, VirtualListScrollHandle = { new: () => ({ release() {} }) };
    export const v_virtual_list = (id, count, _heights, key, renderRange) => { const el = div().id(id); el.keys = Array.from({ length: count }, (_, i) => key(i)); el.renderRange = renderRange; return el; };
  `,
  herdr: `
    const state = () => globalThis.__sidebarTest;
    export const layoutOptions = () => state().layoutOptions ?? {};
    export const agents = () => state().agents ?? [], appHome = () => '/home/.config/herdr-app', checking = () => false, focused = () => state().focus ?? null, home = () => '/home', layout = () => state().layout ?? null;
    export const machines = () => state().machines ?? [{ name: null, layout: 'ready' }], panes = () => state().panes ?? [], props = () => ({}), spaces = () => state().spaces, terminals = () => state().terminals ?? [];
    export const settings = () => state().settings ?? { zoom: 1 };
    export const theme = () => ({ selected: 'selected', hover: 'hover', raised: 'raised', accent: 'accent', foreground: 'foreground', muted: 'muted', dim: 'dim' }), window = () => Object.hasOwn(state(), 'window') ? state().window : ({ active: true });
    export const shared = key => state().shared[key], setShared = (key, value) => { state().shared[key] = value; };
    export const run = (name, args) => state().commands.push({ name, args });
    export const exec = async (...args) => state().exec ? state().exec(...args) : ({ code: 1, stdout: '', stderr: '' }), readTextFile = async path => state().read ? state().read(path) : null, writeTextFile = async (...args) => state().write ? state().write(...args) : null;
    export const notify = value => state().notifications.push(value);
    export const hc = async (...args) => state().hc ? state().hc(...args) : ({ code: 1, stdout: '', stderr: '' }), nextCommand = () => {}, setAgentOrder = () => {}, setBadge = value => { state().badge = value; }, watchFolder = () => {};
    export const closeOverlay = () => {}, openOverlay = spec => { state().overlays.push(spec); return 'overlay'; };
  `,
};
registerHooks({ resolve(specifier, context, next) {
  if (modules[specifier]) return { url: `data:text/javascript,${encodeURIComponent(modules[specifier])}`, shortCircuit: true };
  return next(specifier, context);
} });

const { default: Workstreams } = await import("../mods/workstreams/main.js");
const { groupSpaces, parseNote, treeOrder, workstreamKey } = await import("../mods/workstreams/registry.js");
const { archivedItemKey, deleteWorkstream, WorkstreamDialog } = await import("../mods/workstreams/interactions.js");
const { ackToken } = await import("../mods/workstreams/glance.js");
const { div } = await import("gpui-kit");
const theme = { selected: "selected", hover: "hover", accent: "accent", foreground: "foreground", dim: "dim", raised: "raised" };
const derivedKey = (group, name) => workstreamKey({ space: null, group, name });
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
  state.machines ??= [];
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

function textContent(node) {
  if (typeof node === 'string') return node;
  return node && typeof node === 'object' ? [...(node.children ?? [])].map(textContent).join(' ') : '';
}

function swarmFixture() {
  const lead = 'Pooling: AWS Org Transfer', swarm = `${lead}: 🐝Swarm`, project = '🎱 CAVM Account Pooling';
  const laptop = [{ id: 'lead', name: lead, machine: null, tabs: [] }, { id: 'swarm', name: swarm, machine: null, tabs: [] }];
  const slices = Array.from({ length: 17 }, (_, index) => ({ id: `ws/pr${index + 1}`, name: `${swarm}: pr${index + 1}`, machine: 'ws', tabs: [] }));
  const { state, view } = fixture([...laptop, ...slices]);
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  view.notes = [{ path: '/pooling.md', file: project, type: 'project-index', prefix: 'Pooling', spaces: [], links: [] }];
  return { state, view, lead, swarm, project, laptop, slices };
}

function assertSwarmTree(view, lead, swarm, slices, offline) {
  const rows = JSON.parse(view.snapshot).workstreams;
  assert.equal(rows.filter(row => row.name === lead).length, 1);
  assert.equal(rows.filter(row => row.name === swarm).length, 1);
  assert.equal(rows.find(row => row.name === lead).machine, null);
  const parent = rows.find(row => row.name === swarm);
  assert.equal(parent.machine, null);
  assert.equal(parent.parent, lead);
  for (const slice of slices) {
    const row = rows.find(item => item.name === slice.name);
    assert.ok(row, slice.name);
    assert.equal(row.parent, swarm);
    assert.equal(row.machine, 'ws');
    assert.equal(row.offline, offline);
  }
}

test("live laptop swarm ancestors contain remote slices without duplicate records", () => {
  const { state, view, lead, swarm, slices } = swarmFixture();
  renderFixture(view, state);
  assertSwarmTree(view, lead, swarm, slices, false);
  const known = state.shared['workstreams.known'];
  assert.equal(known[JSON.stringify(['ws', lead])], undefined);
  assert.equal(known[JSON.stringify(['ws', swarm])], undefined);
  assert.ok(known[JSON.stringify([null, swarm])]);
});

test("remote slices remain under a closed remembered laptop swarm parent", () => {
  const { state, view, lead, swarm, laptop, slices } = swarmFixture();
  renderFixture(view, state);
  state.spaces = [laptop[0], ...slices];
  renderFixture(view, state);
  assertSwarmTree(view, lead, swarm, slices, false);
  const parent = JSON.parse(view.snapshot).workstreams.find(row => row.name === swarm);
  assert.equal(parent.space, null);
  assert.equal(state.shared['workstreams.known'][JSON.stringify(['ws', swarm])], undefined);
});

test("offline remote slices remain under the live laptop swarm parent", () => {
  const { state, view, lead, swarm, laptop, slices } = swarmFixture();
  renderFixture(view, state);
  state.spaces = laptop;
  state.machines[1].layout = 'unavailable';
  renderFixture(view, state);
  assertSwarmTree(view, lead, swarm, slices, true);
});

test("phantom remote ancestors merge without deleting any slices", () => {
  const { state, view, lead, swarm, project, laptop, slices } = swarmFixture();
  renderFixture(view, state);
  state.spaces = [laptop[0]];
  state.machines[1].layout = 'unavailable';
  const saved = state.shared['workstreams.known'];
  saved[JSON.stringify(['ws', lead])] = { name: lead, machine: 'ws', project };
  saved[JSON.stringify(['ws', swarm])] = { name: swarm, machine: 'ws', project };
  renderFixture(view, state);
  assertSwarmTree(view, lead, swarm, slices, true);
  const healed = state.shared['workstreams.known'];
  assert.equal(healed[JSON.stringify(['ws', lead])], undefined);
  assert.equal(healed[JSON.stringify(['ws', swarm])], undefined);
  for (const slice of slices) assert.equal(healed[JSON.stringify(['ws', slice.name])].spaceId, slice.id);
  assert.deepEqual(state.commands, []);
  renderFixture(view, state);
  assert.equal(state.shared['workstreams.known'], healed);
});

test("a phantom lead merges while the only remembered swarm parent remains", () => {
  const { state, view, lead, swarm, project, laptop, slices } = swarmFixture();
  state.spaces = [laptop[0], ...slices];
  renderFixture(view, state);
  const saved = state.shared['workstreams.known'];
  saved[JSON.stringify(['ws', lead])] = { name: lead, machine: 'ws', project };
  renderFixture(view, state);
  const rows = JSON.parse(view.snapshot).workstreams;
  assert.equal(rows.filter(row => row.name === lead).length, 1);
  assert.equal(rows.filter(row => row.name === swarm).length, 1);
  assert.equal(rows.find(row => row.name === swarm).machine, 'ws');
  assert.equal(rows.find(row => row.name === swarm).parent, lead);
  for (const slice of slices) assert.equal(rows.find(row => row.name === slice.name).parent, swarm);
  assert.equal(state.shared['workstreams.known'][JSON.stringify(['ws', lead])], undefined);
  assert.ok(state.shared['workstreams.known'][JSON.stringify(['ws', swarm])]);
  assert.deepEqual(state.commands, []);
});

test("a laptop swarm space stays remembered after closing even beside a live namesake", () => {
  const { state, view, lead, swarm, laptop, slices } = swarmFixture();
  const remote = { id: 'ws/swarm', name: swarm, machine: 'ws', tabs: [] };
  state.spaces.push(remote);
  renderFixture(view, state);
  assert.equal(state.shared['workstreams.known'][JSON.stringify([null, swarm])].spaceId, 'swarm');
  state.spaces = [laptop[0], remote, ...slices];
  renderFixture(view, state);
  renderFixture(view, state);
  const known = state.shared['workstreams.known'];
  assert.equal(known[JSON.stringify([null, swarm])].spaceId, undefined);
  assert.equal(known[JSON.stringify([null, swarm])].hadSpace, true);
  assert.ok(known[JSON.stringify(['ws', swarm])]);
  const rows = JSON.parse(view.snapshot).workstreams;
  assert.equal(rows.filter(row => row.name === swarm).length, 2);
  assert.ok(rows.some(row => row.name === swarm && row.machine === null && row.parent === lead));
  for (const slice of slices) assert.ok(known[JSON.stringify(['ws', slice.name])]);
});

test("remembered workstreams survive closing, child loss, and an unavailable machine", () => {
  const all = [
    { id: 'p', name: 'P', machine: null, tabs: [{ id: 'p1' }] },
    { id: 'c', name: 'P: parent: child', machine: null, tabs: [{ id: 'c1' }] },
    { id: 'r', name: 'P: remote', machine: 'ws', tabs: [{ id: 'r1' }] },
    { id: 'task', name: 'Dentist', machine: null, tabs: [] },
  ];
  const { state, view } = fixture(all);
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  renderFixture(view, state);
  const saved = state.shared['workstreams.known'];
  assert.deepEqual(Object.values(saved).map(item => item.name).sort(), ['P', 'P: parent', 'P: parent: child', 'P: remote']);
  renderFixture(view, state);
  assert.equal(state.shared['workstreams.known'], saved);
  assert.equal(JSON.parse(view.snapshot).workstreams.filter(item => item.name === 'P: parent').length, 1);
  state.spaces = [all[0]];
  state.machines[1].layout = 'unavailable';
  const root = renderFixture(view, state), items = JSON.parse(view.snapshot).workstreams;
  assert.deepEqual(items.filter(item => item.name.startsWith('P: parent')).map(item => [item.name, item.space, item.offline]), [
    ['P: parent', null, false], ['P: parent: child', null, false],
  ]);
  const remote = items.find(item => item.name === 'P: remote');
  assert.equal(remote.space, null);
  assert.equal(remote.offline, true);
  const row = findElement(root, `space-${workstreamKey({ space: null, group: 'P', name: 'P: remote', machine: 'ws' })}`);
  assert.ok(row?.id);
  assert.equal(row.children.at(-1).children[0], 'offline');
  row.handlers.on_click();
  assert.equal(state.commands.length, 0);
  state.machines[1].layout = 'ready';
  renderFixture(view, state);
  assert.equal(JSON.parse(view.snapshot).workstreams.find(item => item.name === 'P: remote').offline, true);
});

test("a remembered parent remains after its last child is explicitly deleted", () => {
  const { state, view } = fixture([{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'c', name: 'P: parent: child', machine: null, tabs: [] }]);
  renderFixture(view, state);
  deleteWorkstream('P: parent: child', null);
  state.spaces = [state.spaces[0]];
  renderFixture(view, state);
  assert.ok(JSON.parse(view.snapshot).workstreams.some(item => item.name === 'P: parent' && item.space === null));
});


test("project header menu and centered confirmation have ids and count both machines", async () => {
  const { state, view } = fixture([
    { id: 'a', name: 'P: a', machine: null, tabs: [{ id: 'a1' }] },
    { id: 'ws/b', name: 'P: b', machine: 'ws', tabs: [{ id: 'b1' }, { id: 'b2' }] },
  ]);
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  const path = '/vault/Project.md', text = '---\ntype: project-index\nherdr_prefix: P\nherdr_links: [https://github.com/a/b/pull/1]\n---\nbody\n';
  view.notes = [parseNote(path, text, true)];
  view.requestRepo = () => {};
  let file = text;
  state.exec = async () => ({ code: 0, stdout: path + '\0', stderr: '' });
  state.read = async requested => requested === path ? file : null;
  state.write = async (_path, next, expected) => { assert.equal(file, expected); file = next; };
  const root = renderFixture(view, state);
  state.shared['workstreams.known'][JSON.stringify(['ws', 'P: remembered'])] = { name: 'P: remembered', machine: 'ws', project: 'Project' };
  findElement(root, 'project-name-Project').handlers.right({}, { stop_propagation() {} });
  const props = state.overlays.at(-1).props, focus = { focus() {} };
  const menu = new WorkstreamDialog({ ...props, overlay: 'overlay' }, { focus_handle: () => focus });
  const menuRoot = menu.render(), list = findElement(menuRoot, 'workstreams-choices');
  const index = menu.menuItems().findIndex(item => item.action === 'delete-project');
  assert.ok(index >= 0);
  const rendered = list.renderRange({ start: 0, end: list.keys.length });
  assert.ok(rendered.some(entry => entry.id === `workstreams-choice-${index}`));
  menu.choose('delete-project', {});
  const overlay = state.overlays.at(-1);
  assert.equal(overlay.kind, 'dialog');
  const confirm = new WorkstreamDialog({ ...overlay.props, overlay: 'overlay' }, { focus_handle: () => focus });
  const content = confirm.render(), words = textContent(content);
  assert.match(words, /3 workstreams under it and closes 1 tab on laptop and 2 tabs on ws/);
  assert.match(words, /Unlinks “Project” from the sidebar \(the note stays\)/);
  assert.ok(findElement(content, 'workstreams-cancel-delete-project'));
  assert.ok(findElement(content, 'workstreams-confirm-delete-project'));
  let pending;
  confirm.submit({ notify() {}, spawn(work) { pending = work({ notify() {} }); } });
  await pending;
  assert.deepEqual(state.commands.map(command => command.args.id), ['a', 'ws/b']);
  assert.deepEqual(state.shared['workstreams.known'], {});
  assert.equal(file, '---\ntype: project-index\n---\nbody\n');
});

test("a note-only project disappears after deletion and registry refresh", async () => {
  const { state, view } = fixture([]), path = '/vault/Project.md';
  let file = '---\ntype: project-index\nherdr_links: [https://github.com/a/b/pull/1]\n---\nbody\n';
  view.notes = [parseNote(path, file, true)];
  view.requestRepo = () => {};
  state.read = async () => file;
  state.write = async (_path, next, expected) => { assert.equal(file, expected); file = next; };
  const root = renderFixture(view, state);
  findElement(root, 'project-name-Project').handlers.right({}, { stop_propagation() {} });
  const props = state.overlays.at(-1).props, focus = { focus() {} };
  const confirm = new WorkstreamDialog({ ...props, menu: 'delete-project-confirm', overlay: 'overlay' }, { focus_handle: () => focus });
  assert.match(textContent(confirm.render()), /0 workstreams under it and closes 0 tabs/);
  let pending;
  confirm.submit({ notify() {}, spawn(work) { pending = work({ notify() {} }); } });
  await pending;
  view.notes = [parseNote(path, file, true)];
  assert.equal(findElement(renderFixture(view, state), 'project-name-Project'), null);
});

test("a project confirmation refuses an offline remembered space", () => {
  const { state, view } = fixture([{ id: 'a', name: 'P: a', machine: null, tabs: [] }, { id: 'ws/b', name: 'P: b', machine: 'ws', tabs: [{ id: 'b' }] }]);
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  renderFixture(view, state);
  state.spaces.pop();
  state.machines[1].layout = 'unavailable';
  const root = renderFixture(view, state);
  findElement(root, 'project-name-P').handlers.right({}, { stop_propagation() {} });
  const confirm = new WorkstreamDialog({ ...state.overlays.at(-1).props, menu: 'delete-project-confirm', overlay: 'overlay' }, { focus_handle: () => ({ focus() {} }) });
  const content = confirm.render();
  assert.match(textContent(content), /ws is offline; delete it once it's back/);
  assert.equal(findElement(content, 'workstreams-confirm-delete-project'), null);
  assert.ok(findElement(content, 'workstreams-cancel-delete-project'));
});

test("a project main-space header offers project deletion too", () => {
  const { state, view } = fixture([{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'a', name: 'P: a', machine: null, tabs: [] }]);
  const root = renderFixture(view, state);
  findElement(root, 'space-p').handlers.right({}, { stop_propagation() {} });
  const props = state.overlays.at(-1).props;
  assert.ok(WorkstreamDialog.prototype.menuItems.call({ menu: props.menu, p: props, project: props.project }).some(item => item.action === 'delete-project'));
});
test("delete menu confirms descendant and tab counts before deleting", () => {
  const { state, view } = fixture([
    { id: 'p', name: 'P', machine: null, tabs: [] },
    { id: 'a', name: 'P: a', machine: null, tabs: [{ id: 'a1' }] },
    { id: 'b', name: 'P: a: b', machine: null, tabs: [{ id: 'b1' }, { id: 'b2' }] },
  ]);
  const root = renderFixture(view, state);
  findElement(root, 'space-a').handlers.right({}, { stop_propagation() {} });
  const p = state.overlays.at(-1).props;
  const dialog = { p, space: p.space, open(menu) { this.menu = menu; } };
  WorkstreamDialog.prototype.choose.call(dialog, 'delete', {});
  assert.equal(dialog.menu, 'delete-confirm');
  const handle = { focus() {} };
  const confirm = new WorkstreamDialog({ ...p, menu: 'delete-confirm', overlay: 'overlay' }, { focus_handle: () => handle });
  const content = confirm.render();
  assert.equal(content.children[1].children[0], 'This also deletes 1 workstream under it and closes 3 tabs.');
  confirm.submit({ notify() {} });
  assert.deepEqual(state.commands.filter(item => item.name === 'space.close').map(item => item.args.id), ['a', 'b']);
  assert.deepEqual(Object.values(state.shared['workstreams.known']).map(item => item.name), ['P']);
  assert.equal(state.overlays.at(-1).kind, 'popup');
});

test("delete confirmation counts tabs and descendants across machines", () => {
  const { state, view, lead, laptop, slices } = swarmFixture();
  laptop[0].tabs = [{ id: 'lead-tab' }];
  for (const slice of slices) slice.tabs = [{ id: `${slice.id}/tab` }];
  const root = renderFixture(view, state);
  findElement(root, 'space-lead').handlers.right({}, { stop_propagation() {} });
  const p = state.overlays.at(-1).props, handle = { focus() {} };
  const dialog = new WorkstreamDialog({ ...p, menu: 'delete-confirm', overlay: 'overlay' }, { focus_handle: () => handle });
  assert.equal(dialog.render().children[1].children[0], 'This also deletes 18 workstreams under it and closes 1 tab on laptop and 17 tabs on ws.');
  dialog.submit({ notify() {} });
  assert.equal(state.commands.filter(command => command.name === 'space.close').length, 19);
  assert.ok(!Object.values(state.shared['workstreams.known']).some(record => record.name.startsWith(lead)));
});

test("delete confirmation refuses an offline remote descendant", () => {
  const { state, view, lead, laptop } = swarmFixture();
  renderFixture(view, state);
  state.spaces = laptop;
  state.machines[1].layout = 'unavailable';
  const root = renderFixture(view, state);
  findElement(root, 'space-lead').handlers.right({}, { stop_propagation() {} });
  const p = state.overlays.at(-1).props, handle = { focus() {} };
  const dialog = new WorkstreamDialog({ ...p, menu: 'delete-confirm', overlay: 'overlay' }, { focus_handle: () => handle });
  const content = dialog.render();
  assert.equal(content.children[1].children[0], "ws is offline; delete it once it's back");
  assert.equal(findElement(content, 'workstreams-confirm-delete'), null);
  dialog.submit({ notify() {} });
  assert.ok(state.shared['workstreams.known'][JSON.stringify([null, lead])]);
  assert.deepEqual(state.commands, []);
});

test("offline delete dialog refuses an open remembered space and permits deletion after return", () => {
  const remote = { id: 'ws/a', name: 'P: a', machine: 'ws', tabs: [{ id: 'ws/t' }] };
  const { state, view } = fixture([{ id: 'p', name: 'P', machine: null, tabs: [] }, remote]);
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  renderFixture(view, state);
  state.spaces = [state.spaces[0]];
  state.machines[1].layout = 'unavailable';
  const root = renderFixture(view, state);
  const key = workstreamKey({ space: null, group: 'P', name: 'P: a', machine: 'ws' });
  findElement(root, `space-${key}`).handlers.right({}, { stop_propagation() {} });
  const p = state.overlays.at(-1).props, handle = { focus() {} };
  const dialog = new WorkstreamDialog({ ...p, menu: 'delete-confirm', overlay: 'overlay' }, { focus_handle: () => handle });
  let content = dialog.render();
  assert.equal(content.children[1].children[0], "ws is offline; delete it once it's back");
  assert.equal(findElement(content, 'workstreams-confirm-delete'), null);
  dialog.submit({ notify() {} });
  assert.ok(state.shared['workstreams.known'][JSON.stringify(['ws', 'P: a'])]);
  assert.deepEqual(state.commands, []);
  state.machines[1].layout = 'ready';
  state.spaces.push(remote);
  content = dialog.render();
  assert.notEqual(content.children[1].children[0], "ws is offline; delete it once it's back");
  assert.ok(findElement(content, 'workstreams-confirm-delete'));
  dialog.submit({ notify() {} });
  assert.deepEqual(state.commands.map(command => command.args.id), ['ws/a']);
});

test("an external Herdr rename keeps the original workstream", () => {
  const { state, view } = fixture([{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'a', name: 'P: old', machine: null, tabs: [] }]);
  renderFixture(view, state);
  state.spaces[1] = { ...state.spaces[1], name: 'P: new' };
  renderFixture(view, state);
  const rows = JSON.parse(view.snapshot).workstreams;
  assert.equal(rows.find(item => item.name === 'P: old').space, null);
  assert.equal(rows.find(item => item.name === 'P: new').space, 'a');
});

test("the first render remembers workstreams even while the note registry loads", () => {
  const { state, view } = fixture([{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'a', name: 'P: parent: child', machine: null, tabs: [] }]);
  view.registryReady = false;
  renderFixture(view, state);
  state.spaces = [state.spaces[0]];
  renderFixture(view, state);
  assert.ok(JSON.parse(view.snapshot).workstreams.some(item => item.name === 'P: parent: child' && item.space === null));
});

test("registry readiness reconciles provisional projects using the loaded note", () => {
  const { state, view } = fixture([{ id: 'p', name: 'Pool', machine: null, tabs: [] }, { id: 'c', name: 'Pool: work', machine: null, tabs: [] }]);
  state.machines = [{ name: null, layout: 'ready' }];
  view.registryReady = false;
  renderFixture(view, state);
  assert.equal(state.shared['workstreams.known'][JSON.stringify([null, 'Pool: work'])].tentative, true);
  view.notes = [{ file: 'Project', type: 'project-index', prefix: 'Pool', spaces: [], links: [] }];
  view.registryReady = true;
  renderFixture(view, state);
  const record = state.shared['workstreams.known'][JSON.stringify([null, 'Pool: work'])];
  assert.equal(record.project, 'Project');
  assert.equal(record.tentative, undefined);
  assert.equal(JSON.parse(view.snapshot).workstreams.find(item => item.name === 'Pool: work').project, 'Project');
});

test("registry readiness reconciles workstreams whose spaces closed during loading", () => {
  const { state, view } = fixture([{ id: 'p', name: 'Pool', machine: null, tabs: [] }, { id: 'c', name: 'Pool: work', machine: null, tabs: [] }]);
  state.machines = [{ name: null, layout: 'ready' }];
  view.registryReady = false;
  renderFixture(view, state);
  state.spaces = [];
  view.notes = [{ file: 'Project', type: 'project-index', prefix: 'Pool', spaces: [], links: [] }];
  view.registryReady = true;
  renderFixture(view, state);
  const record = state.shared['workstreams.known'][JSON.stringify([null, 'Pool: work'])];
  assert.equal(record.project, 'Project');
  assert.equal(record.tentative, undefined);
  assert.equal(JSON.parse(view.snapshot).workstreams.find(item => item.name === 'Pool: work').project, 'Project');
});

test("an offline remembered project main remains the only project header", () => {
  const { state, view } = fixture([{ id: 'ws/p', name: 'P', machine: 'ws', tabs: [] }, { id: 'ws/a', name: 'P: a', machine: 'ws', tabs: [] }]);
  state.machines = [{ name: 'ws', layout: 'ready' }];
  renderFixture(view, state);
  state.spaces = [];
  state.machines[0].layout = 'unavailable';
  const root = renderFixture(view, state);
  assert.equal(findElement(root, 'project-name-P'), null);
  const row = findElement(root, `space-${workstreamKey({ space: null, group: 'P', name: 'P', machine: 'ws' })}`);
  assert.ok(row);
  assert.equal(row.children.at(-1).children[0], 'offline');
  const rows = JSON.parse(view.snapshot).workstreams;
  assert.equal(rows.filter(item => item.name === 'P').length, 1);
  assert.equal(rows.find(item => item.name === 'P: a').parent, 'P');
});

test("duplicate named spaces settle without rewriting shared state every render", () => {
  const { state, view } = fixture([{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'a', name: 'P: same', machine: null, tabs: [] }, { id: 'b', name: 'P: same', machine: null, tabs: [] }]);
  state.machines = [{ name: null, layout: 'ready' }];
  renderFixture(view, state);
  const saved = state.shared['workstreams.known'];
  assert.equal(saved[JSON.stringify([null, 'P: same'])].spaceId, 'a');
  renderFixture(view, state);
  assert.equal(state.shared['workstreams.known'], saved);
  renderFixture(view, state);
  assert.equal(state.shared['workstreams.known'], saved);
});

test("a closed remembered project main is the project header, not a duplicate child", () => {
  const { state, view } = fixture([{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'a', name: 'P: a', machine: null, tabs: [] }, { id: 'b', name: 'External', machine: null, tabs: [] }]);
  state.machines = [{ name: null, layout: 'ready' }];
  state.shared['workstreams.projects'] = { b: 'P' };
  renderFixture(view, state);
  state.spaces = state.spaces.slice(1);
  const root = renderFixture(view, state);
  assert.equal(findElement(root, 'project-name-P'), null);
  assert.ok(findElement(root, `space-${derivedKey('P', 'P')}`));
  const rows = JSON.parse(view.snapshot).workstreams;
  assert.equal(rows.filter(item => item.name === 'P').length, 1);
  assert.equal(rows.find(item => item.name === 'P: a').parent, 'P');
  assert.equal(rows.find(item => item.name === 'External').parent, 'P');
  state.shared['workstreams.tab'] = 'prs';
  renderFixture(view, state);
});

test("delete request nudges during a drain trigger another drain without idle renders", async () => {
  const { state, view } = fixture([]), jobs = [];
  let release, calls = 0, notifications = 0;
  state.exec = () => ++calls === 1 ? new Promise(resolve => { release = resolve; }) : Promise.resolve({ code: 1, stdout: '', stderr: '' });
  const cx = { notify() { notifications++; }, spawn(work) { jobs.push(work(cx)); } };
  view.startDeleteRequests(cx);
  view.startDeleteRequests(cx);
  release({ code: 1, stdout: '', stderr: '' });
  await jobs[0];
  await jobs[1];
  assert.equal(calls, 2);
  assert.equal(notifications, 0);
});

test("a handled delete request notifies the sidebar once", async () => {
  const { state, view } = fixture([{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'a', name: 'P: a', machine: null, tabs: [] }]);
  state.machines = [{ name: null, layout: 'ready' }];
  renderFixture(view, state);
  const dir = '/home/.config/herdr-app/data/workstreams/requests', request = `${dir}/one.request.json`;
  const files = new Map([[request, JSON.stringify({ id: 'one', name: 'P: a', machine: null, at: Date.now() })]]);
  state.exec = async () => ({ code: 0, stdout: `${request}\0`, stderr: '' });
  state.read = async path => files.get(path) ?? null;
  state.write = async (path, text) => files.set(path, text);
  let job, notifications = 0;
  const cx = { notify() { notifications++; }, spawn(work) { job = work(cx); } };
  view.startDeleteRequests(cx);
  await job;
  assert.equal(notifications, 1);
  assert.equal(JSON.parse(files.get(`${dir}/one.result.json`)).ok, true);
});

test("project delete waits for the registry before acting on a note-backed project", async () => {
  const { state, view } = fixture([{ id: 'a', name: 'P: a', machine: null, tabs: [] }, { id: 'b', name: 'P: b', machine: null, tabs: [] }]);
  state.machines = [{ name: null, layout: 'ready' }];
  view.registryReady = false;
  renderFixture(view, state);
  const dir = '/home/.config/herdr-app/data/workstreams/requests', request = `${dir}/one.request.json`, note = '/vault/P.md';
  const text = '---\ntype: project-index\nherdr_links: [https://github.com/a/b/pull/1]\n---\nbody\n';
  const files = new Map([[request, JSON.stringify({ id: 'one', name: 'P', machine: null, kind: 'project', at: Date.now() })], [note, text]]);
  state.exec = async command => ({ code: 0, stdout: `${command === 'find' ? request : note}\0`, stderr: '' });
  state.read = async path => files.get(path) ?? null;
  state.write = async (path, text, expected) => { assert.equal(files.get(path) ?? null, expected); files.set(path, text); };
  const jobs = [], cx = { notify() {}, spawn(work) { jobs.push(work(cx)); } };
  view.startDeleteRequests(cx);
  await jobs[0];
  assert.equal(files.get(note), text);
  assert.deepEqual(state.commands, []);
  assert.equal(files.has(`${dir}/one.result.json`), false);
  assert.ok(files.has(`${dir}/one.loading.json`));
  view.scanRegistry(cx);
  await jobs[1];
  await jobs[2];
  assert.equal(files.get(note), '---\ntype: project-index\n---\nbody\n');
  assert.equal(JSON.parse(files.get(`${dir}/one.result.json`)).ok, true);
  assert.deepEqual(state.commands.map(command => command.args.id), ['a', 'b']);
});

test("deferred project deletion reconciles tentative workstreams before any render", async () => {
  const { state, view } = fixture([{ id: 'a', name: 'P: a', machine: null, tabs: [{ id: 't' }] }, { id: 'b', name: 'P: b', machine: null, tabs: [] }]);
  state.machines = [{ name: null, layout: 'ready' }];
  view.registryReady = false;
  renderFixture(view, state);
  assert.equal(state.shared['workstreams.known'][JSON.stringify([null, 'P: a'])].project, 'P');
  assert.equal(state.shared['workstreams.known'][JSON.stringify([null, 'P: b'])].tentative, true);
  state.spaces.pop();
  const dir = '/home/.config/herdr-app/data/workstreams/requests', request = `${dir}/one.request.json`, note = '/vault/Project.md';
  const text = '---\ntype: project-index\nherdr_prefix: P\nherdr_links: [https://github.com/a/b/pull/1]\n---\nbody\n';
  const files = new Map([[request, JSON.stringify({ id: 'one', name: 'Project', machine: null, kind: 'project', at: Date.now() })], [note, text]]);
  state.exec = async command => ({ code: 0, stdout: `${command === 'find' ? request : note}\0`, stderr: '' });
  state.read = async path => files.get(path) ?? null;
  state.write = async (path, next, expected) => { assert.equal(files.get(path) ?? null, expected); files.set(path, next); };
  const jobs = [], cx = { notify() {}, spawn(work) { jobs.push(work(cx)); } };
  view.startDeleteRequests(cx);
  await jobs[0];
  assert.equal(files.has(`${dir}/one.result.json`), false);
  view.scanRegistry(cx);
  await jobs[1];
  await jobs[2];
  const result = JSON.parse(files.get(`${dir}/one.result.json`));
  assert.equal(result.ok, true);
  assert.deepEqual(new Set(result.deleted), new Set(['P: a', 'P: b']));
  assert.deepEqual(state.commands.map(command => command.args.id), ['a']);
  assert.deepEqual(state.shared['workstreams.known'], {});
  assert.equal(files.get(note), '---\ntype: project-index\n---\nbody\n');
});

test("a registry scan starting during request discovery defers project deletion", async () => {
  const { state, view } = fixture([{ id: 'a', name: 'P: a', machine: null, tabs: [] }, { id: 'b', name: 'P: b', machine: null, tabs: [] }]);
  state.machines = [{ name: null, layout: 'ready' }];
  renderFixture(view, state);
  const dir = '/home/.config/herdr-app/data/workstreams/requests', request = `${dir}/one.request.json`;
  const files = new Map([[request, JSON.stringify({ id: 'one', name: 'P', machine: null, kind: 'project', at: Date.now() })]]);
  let release;
  state.exec = () => new Promise(resolve => { release = resolve; });
  state.read = async path => files.get(path) ?? null;
  state.write = async (path, text, expected) => { assert.equal(files.get(path) ?? null, expected); files.set(path, text); };
  let job;
  const cx = { notify() {}, spawn(work) { job = work(cx); } };
  view.startDeleteRequests(cx);
  view.registryReady = false;
  release({ code: 0, stdout: `${request}\0`, stderr: '' });
  await job;
  assert.ok(files.has(`${dir}/one.loading.json`));
  assert.equal(files.has(`${dir}/one.result.json`), false);
  assert.deepEqual(state.commands, []);
});

test("an external rename that changes only the leading emoji retains both full names", () => {
  const { state, view } = fixture([{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'a', name: '🧪 P: a', machine: null, tabs: [] }]);
  renderFixture(view, state);
  state.spaces[1] = { ...state.spaces[1], name: 'P: a' };
  renderFixture(view, state);
  const rows = JSON.parse(view.snapshot).workstreams;
  assert.equal(rows.find(item => item.name === '🧪 P: a').space, null);
  assert.equal(rows.find(item => item.name === 'P: a').space, 'a');
});


test("moving a workstream to Tasks forgets it but keeps its descendants in the project", () => {
  const { state, view } = fixture([
    { id: 'p', name: 'P', machine: null, tabs: [] },
    { id: 'a', name: 'P: a', machine: null, tabs: [{ id: 'a1' }] },
    { id: 'b', name: 'P: a: b', machine: null, tabs: [{ id: 'b1' }] },
  ]);
  renderFixture(view, state);
  const dialog = { space: state.spaces[1], p: { notes: [] }, pendingMove: { project: null }, alive: () => true, close() {} };
  WorkstreamDialog.prototype.moveChoice.call(dialog, false, {});
  renderFixture(view, state);
  const rows = JSON.parse(view.snapshot).workstreams;
  assert.deepEqual(rows.filter(item => item.name === 'P: a').map(item => [item.space, item.project]), [['a', null]]);
  assert.equal(rows.find(item => item.name === 'P: a: b').project, 'P');
  assert.equal(state.shared['workstreams.known'][JSON.stringify([null, 'P: a'])], undefined);
  assert.ok(state.shared['workstreams.known'][JSON.stringify([null, 'P: a: b'])]);
  state.spaces = state.spaces.filter(item => item.id !== 'a');
  renderFixture(view, state);
  const remaining = JSON.parse(view.snapshot).workstreams;
  assert.equal(remaining.some(item => item.name === 'P: a'), false);
  assert.ok(remaining.some(item => item.name === 'P: a: b' && item.project === 'P'));
});



test('space rows show the leading emoji from their displayed segment and keep full names for actions', () => {
  const spaces = [
    { id: 'main', name: 'Pool', machine: null, tabs: [] },
    { id: 'child', name: 'Pool: 👩🏽‍💻  Work', machine: null, tabs: [] },
    { id: 'task', name: '🇨🇦  Task', machine: null, tabs: [] },
  ];
  const { state, view } = fixture(spaces);
  view.notes = [{ path: '/vault/project.md', file: '🎱 Account Pooling', type: 'project-index', prefix: 'Pool', spaces: [], links: [] }];
  state.layoutOptions = { space_marks: 'letter' };
  const root = renderFixture(view, state);
  for (const [id, emoji, text, tooltip, dragLabel] of [
    ['main', '🎱', 'Account Pooling', 'Pool', '🎱 Account Pooling'],
    ['child', '👩🏽‍💻', 'Work', 'Pool: 👩🏽‍💻  Work', '👩🏽‍💻  Work'],
    ['task', '🇨🇦', 'Task', '🇨🇦  Task', '🇨🇦  Task'],
  ]) {
    const row = findElement(root, `space-${id}`), mark = row.children[1];
    assert.deepEqual(mark.styles.w, [15]);
    assert.deepEqual(mark.children[0].styles.text_size, [13]);
    assert.equal(mark.children[0].children[0], emoji);
    assert.equal(textContent(row.children[2]), text);
    assert.deepEqual(row.styles.tooltip, [tooltip]);
    row.handlers.left(press);
    assert.equal(view.drag.label, dragLabel);
    assert.equal(view.drag.space.name, tooltip);
  }
});

test('letter mode uses Herdr strong colors and the displayed name for the letter', () => {
  const spaces = [
    { id: 'main', name: 'Pool', machine: null, tabs: [] },
    { id: 'child', name: 'Pool: zebra', machine: null, tabs: [] },
    { id: 'task', name: 'task', machine: null, tabs: [] },
  ];
  const { state, view } = fixture(spaces);
  view.notes = [{ path: '/vault/project.md', file: 'Account Pooling', type: 'project-index', prefix: 'Pool', spaces: [], links: [] }];
  state.layoutOptions = { space_marks: 'letter' };
  state.shared['space.colors'] = { main: 'ansi3', child: 'ansi4' };
  const root = renderFixture(view, state);
  for (const [id, letter, fill, text] of [['main', 'A', '#c8653a', 'Account Pooling'], ['child', 'Z', '#3f74d9', 'zebra'], ['task', 'T', '#2f8f55', 'task']]) {
    const row = findElement(root, `space-${id}`), mark = row.children[1];
    assert.deepEqual(mark.styles.size, [18]);
    assert.deepEqual(mark.styles.rounded, [5]);
    assert.deepEqual(mark.styles.bg, [fill]);
    assert.deepEqual(mark.styles.text_size, [10.5]);
    assert.ok('font_bold' in mark.styles);
    assert.deepEqual(mark.styles.text_color, ['#ffffff']);
    assert.equal(mark.children[0], letter);
    assert.equal(textContent(row.children[2]), text);
  }
});

test('letter mode gives spaces with no stored color different colors, the same one each render', () => {
  const spaces = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'].map((id, index) => ({ id, name: id, index, machine: null, tabs: [] }));
  const { state, view } = fixture(spaces);
  state.layoutOptions = { space_marks: 'letter' };
  const fills = () => spaces.map(({ id }) => findElement(renderFixture(view, state), `space-${id}`).children[1].styles.bg[0]);
  const first = fills();
  assert.ok(new Set(first).size > 1, first.join(' '));
  assert.deepEqual(fills(), first);
});

test('color mode and a missing layout option leave non-emoji rows unmarked', () => {
  for (const options of [{}, { space_marks: 'color' }]) {
    const { state, view } = fixture([{ id: 'task', name: 'Task', machine: null, tabs: [] }]);
    state.layoutOptions = options;
    const row = findElement(renderFixture(view, state), 'space-task');
    assert.equal(textContent(row.children[1]), 'Task');
    assert.equal(row.children.length, 3);
  }
});

test('rail replaces space numbers only with emoji from the displayed segment', () => {
  const spaces = [
    { id: 'main', name: 'Pool', index: 1, machine: null, tabs: [] },
    { id: 'child', name: 'Pool: 🖥️ Work', index: 2, machine: null, tabs: [] },
    { id: 'task', name: 'Plain', index: 3, machine: null, tabs: [] },
  ];
  const { state, view } = fixture(spaces);
  view.notes = [{ path: '/vault/project.md', file: '🎱 Account Pooling', type: 'project-index', prefix: 'Pool', spaces: [], links: [] }];
  const root = renderFixture(view, state, 100);
  for (const [id, mark, name] of [['main', '🎱', 'Pool'], ['child', '🖥️', 'Pool: 🖥️ Work'], ['task', '3', 'Plain']]) {
    const row = findElement(root, `space-${id}`);
    assert.equal(row.children[1].children[0], mark);
    assert.deepEqual(row.styles.tooltip, [name]);
  }
});

test('the rail has an expand button that widens the sidebar back out', () => {
  const { state, view } = fixture([{ id: 'a', name: 'Plain', index: 1, machine: null, tabs: [] }]);
  state.layout = { id: 'root', children: [{ id: 'sidebar', size: { px: 76 } }] };
  findElement(renderFixture(view, state, 100), 'rail-expand').handlers.on_click();
  assert.deepEqual(state.commands, [{ name: 'layout.resize', args: { id: 'sidebar', px: 268 } }]);
  assert.equal(findElement(renderFixture(view, state, 300), 'rail-expand') ?? undefined, undefined);
});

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

test('flat tasks with matching name prefixes can nest when neither is a tree descendant', async () => {
  const spaces = [{ id: 'x', name: 'X', machine: null }, { id: 'xy', name: 'X: y', machine: null }];
  const { state, view } = fixture(spaces);
  state.shared['workstreams.projects'] = { xy: null };
  view.dirs = [];
  const group = groupSpaces(spaces, [], { xy: null }).find(item => item.tasks), entries = treeOrder(group, new Set());
  const row = id => view.spaceRow(entries.find(entry => entry.item.space.id === id), group, null, null, theme);
  row('x').handlers.left(press);
  view.dragMove(move(116, 230, 26, 30), cx);
  row('xy').handlers.on_hover(true, cx);
  assert.equal(view.hoveredDrop.place, 'into');
  let pending;
  view.drop({ notify() {}, spawn(work) { pending = work(); } });
  await pending;
  assert.deepEqual(state.commands.map(({ name, args }) => ({ name, args })), [{ name: 'space.rename', args: { id: 'x', name: 'X: y: X' } }]);
  assert.equal(state.shared['workstreams.projects'].x, 'X: y');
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

function terminalDragFixture() {
  const spaces = [
    { id: 'a', name: 'Alpha', machine: null, tabs: [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }] },
    { id: 'b', name: 'Beta', machine: null, tabs: [{ id: 'b1' }, { id: 'b2' }] },
    { id: 'c', name: 'Solo', machine: null, tabs: [{ id: 'c1' }] },
    { id: 'remote', name: 'Remote', machine: 'remote', tabs: [{ id: 'remote/r1' }] },
  ];
  const { state, view } = fixture(spaces);
  state.machines = [{ name: null, layout: 'ready' }, { name: 'remote', layout: 'ready' }];
  state.shared['workstreams.expanded'] = ['space:a', 'space:b', 'space:c', 'space:remote'];
  state.panes = [
    { pane: 'pa1', terminal: 'a1', tab: 'a1' }, { pane: 'pa2', terminal: 'a2', tab: 'a2' },
    { pane: 'pa3', terminal: 'a3', tab: 'a3' }, { pane: 'pb1', terminal: 'b1', tab: 'b1' },
    { pane: 'pb2', terminal: 'b2', tab: 'b2' }, { pane: 'pc1', terminal: 'c1', tab: 'c1' },
    { pane: 'remote/pr1', terminal: 'remote/r1', tab: 'remote/r1' },
  ];
  state.agents = state.panes.filter(p => !['a3', 'b2'].includes(p.terminal)).map(p => ({
    address: p.terminal, pane: p.pane, tab: p.tab, space: spaces.find(s => s.tabs.some(t => t.id === p.tab)).id,
    title: p.terminal, status: 'idle', focused: false,
  }));
  const begin = (source, target, y) => {
    const root = renderFixture(view, state);
    findElement(root, source).handlers.left(press);
    root.handlers.on_window_mouse_move(dragTo, cx);
    const destination = findElement(renderFixture(view, state), target);
    assert.ok(destination, `missing target ${target}`);
    destination.handlers.on_mouse_move(over(y), cx);
  };
  return { state, view, spaces, begin };
}

test('terminal rows open the destination dialog and carry edge positions through confirmation', () => {
  for (const [target, y, space, position] of [
    ['agent-b1', 15, 'b', null], ['terminal-b2', 1, 'b', { tab: 'b2', place: 'before' }],
    ['agent-c1', 29, 'c', { tab: 'c1', place: 'after' }],
  ]) {
    const { state, view, begin } = terminalDragFixture();
    begin('agent-a1', target, y);
    view.drop(cx);
    const props = state.overlays[0].props;
    assert.equal(props.menu, 'terminal-destination');
    assert.equal(props.destination.id, space);
    assert.deepEqual(props.position, position);
    const dialog = new WorkstreamDialog({ ...props, overlay: 'overlay' }, { ...cx, focus_handle: () => ({ focus() {} }) });
    assert.equal(dialog.view, 'terminal-confirm');
    dialog.terminalMove(false, { ...cx, spawn() {} });
    assert.deepEqual(state.shared['workstreams.terminalMoves'][0].destination, { space: props.destination, ...position });
  }
});

test('picker and rename confirmations have a working Cancel button', () => {
  for (const [view, id] of [['picker', 'workstreams-cancel-picker'], ['link-confirm', 'workstreams-cancel-link'], ['move-confirm', 'workstreams-cancel-move']]) {
    const { state } = terminalDragFixture();
    const dialog = new WorkstreamDialog({ menu: 'terminal-destination', overlay: 'overlay', terminal: 'a1', destination: state.spaces[1] }, { ...cx, focus_handle: () => ({ focus() {} }) });
    dialog.view = view;
    dialog.input = { value: () => '', release() {} };
    dialog.choices = [];
    dialog.pendingLink = { suggestion: 'P: name' };
    dialog.pendingMove = { suggestion: 'P: name' };
    findElement(dialog.render(), id).handlers.on_click({}, cx);
    assert.equal(dialog.closed, true, view);
  }
});

test('Escape cancels a queued move and prevents it from being dispatched', () => {
  const { state } = terminalDragFixture();
  const dialog = new WorkstreamDialog({ menu: 'terminal-destination', overlay: 'overlay', terminal: 'a1', destination: state.spaces[1] }, { ...cx, focus_handle: () => ({ focus() {} }) });
  dialog.terminalMove(false, { ...cx, spawn() {} });
  assert.equal(dialog.closed, false);
  assert.equal(findElement(dialog.render(), 'workstreams-move-terminal').children[0], 'Moving…');
  let stopped = false;
  dialog.render().handlers.on_key_down({ key: 'escape' }, { ...cx, stop_propagation() { stopped = true; } });
  assert.equal(stopped, true);
  assert.equal(dialog.closed, true);
  assert.deepEqual(state.shared['workstreams.terminalMoves'], []);
  assert.equal(state.shared['workstreams.terminalMoveStatus'].overlay, undefined);
});

test('Cancel closes a running move before it commits and signals the worker', () => {
  const { state } = terminalDragFixture();
  const dialog = new WorkstreamDialog({ menu: 'terminal-destination', overlay: 'overlay', terminal: 'a1', destination: state.spaces[1] }, { ...cx, focus_handle: () => ({ focus() {} }) });
  dialog.terminalMove(false, { ...cx, spawn() {} });
  state.shared['workstreams.terminalMoves'] = [];
  state.shared['workstreams.terminalMoveStatus'].overlay = { phase: 'running' };
  findElement(dialog.render(), 'workstreams-cancel-terminal').handlers.on_click({}, cx);
  assert.equal(dialog.closed, true);
  assert.equal(state.shared['workstreams.terminalMoveStatus'].overlay.phase, 'cancelled');
});

test('a committed move stays open on Cancel and Escape until it finishes', async () => {
  const { state } = terminalDragFixture();
  const dialog = new WorkstreamDialog({ menu: 'terminal-destination', overlay: 'overlay', terminal: 'a1', destination: state.spaces[1] }, { ...cx, focus_handle: () => ({ focus() {} }) });
  let release, watcher;
  const gate = new Promise(resolve => { release = resolve; });
  const context = { ...cx, sleep: () => gate, spawn(work) { watcher = work(this); }, stop_propagation() {} };
  dialog.terminalMove(false, context);
  state.shared['workstreams.terminalMoves'] = [];
  state.shared['workstreams.terminalMoveStatus'].overlay = { phase: 'committed' };
  findElement(dialog.render(), 'workstreams-cancel-terminal').handlers.on_click({}, context);
  assert.equal(dialog.closed, false);
  assert.match(textContent(dialog.render()), /Too far along to cancel; finishing/);
  assert.equal(dialog.tooLate, true);
  dialog.render().handlers.on_key_down({ key: 'escape' }, context);
  assert.equal(dialog.closed, false);
  state.shared['workstreams.terminalMoveStatus'].overlay = { phase: 'done' };
  release();
  await watcher;
  assert.equal(dialog.closed, true);
  assert.equal(state.shared['workstreams.terminalMoveStatus'].overlay, undefined);
});

test('a failed terminal move leaves the dialog open with the error and allows retry', async () => {
  const { state } = terminalDragFixture();
  const dialog = new WorkstreamDialog({ menu: 'terminal-destination', overlay: 'overlay', terminal: 'a1', destination: state.spaces[1] }, { ...cx, focus_handle: () => ({ focus() {} }) });
  let release, watcher;
  const gate = new Promise(resolve => { release = resolve; });
  const context = { ...cx, sleep: () => gate, spawn(work) { watcher = work(this); } };
  dialog.terminalMove(false, context);
  state.shared['workstreams.terminalMoves'] = [];
  state.shared['workstreams.terminalMoveStatus'].overlay = { phase: 'failed', error: 'destination disappeared' };
  release();
  await watcher;
  assert.equal(dialog.closed, false);
  assert.equal(dialog.busy, false);
  assert.match(textContent(dialog.render()), /destination disappeared/);
  assert.equal(findElement(dialog.render(), 'workstreams-move-terminal').children[0], 'Move');
});

test('terminal drops on space and project rows still open the right destination', () => {
  for (const [target, menu] of [['space-b', 'terminal-destination'], ['project-name-Project', 'terminal-pick']]) {
    const { state, view, begin } = terminalDragFixture();
    state.spaces[1].name = 'Project: Beta';
    state.spaces[2].name = 'Project: Solo';
    begin('agent-a1', target, 15);
    view.drop(cx);
    assert.equal(state.overlays[0].props.menu, menu);
    if (menu === 'terminal-destination') assert.equal(state.overlays[0].props.destination.id, 'b');
    else assert.equal(state.overlays[0].props.filterGroup, 'Project');
  }
});

test('hovering an invalid terminal row clears a previous target for space and terminal drags', () => {
  for (const [source, valid, invalid] of [
    ['space-a', 'space-b', 'agent-c1'], ['agent-a1', 'space-b', 'agent-remote/r1'],
  ]) {
    const { state, view, begin } = terminalDragFixture();
    begin(source, valid, 15);
    assert.ok(view.hoveredDrop);
    findElement(renderFixture(view, state), invalid).handlers.on_hover(true, cx);
    assert.equal(view.hoveredDrop, null);
    view.drop(cx);
    assert.deepEqual(state.commands, []);
    assert.deepEqual(state.overlays, []);
  }
});

test('terminal edge drops reorder tabs in both directions and put a tab first', () => {
  for (const [source, target, y, id, index] of [
    ['agent-a2', 'agent-a1', 1, 'a2', 1], ['agent-a1', 'terminal-a3', 29, 'a1', 3],
    ['terminal-a3', 'agent-a2', 1, 'a3', 2], ['agent-a1', 'agent-a2', 29, 'a1', 2],
    ['agent-a1', 'terminal-a3', 1, 'a1', 2], ['terminal-a3', 'agent-a1', 29, 'a3', 2],
  ]) {
    const { state, view, begin } = terminalDragFixture();
    begin(source, target, y);
    view.drop(cx);
    assert.deepEqual(state.commands, [{ name: 'tab.move', args: { id, index } }]);
  }
});

test('adjacent tab edges that keep the existing order do nothing', () => {
  for (const [source, target, y] of [['agent-a1', 'agent-a2', 1], ['agent-a2', 'agent-a1', 29]]) {
    const { state, view, begin } = terminalDragFixture();
    begin(source, target, y);
    view.drop(cx);
    assert.deepEqual(state.commands, []);
  }
});

test('a different tab can only target the outer edges of a multi-pane tab', () => {
  for (const [source, target, y, valid] of [
    ['agent-a1', 'agent-b1', 1, true], ['agent-a1', 'agent-b1', 29, false],
    ['agent-a1', 'terminal-b2', 1, false], ['agent-a1', 'terminal-b2', 29, true],
    ['terminal-a3', 'agent-a1', 1, true], ['terminal-a3', 'agent-a1', 29, false],
    ['terminal-a3', 'agent-a2', 1, false], ['terminal-a3', 'agent-a2', 29, true],
  ]) {
    const { state, view, begin } = terminalDragFixture();
    if (target.includes('b')) state.panes[4].tab = 'b1';
    else { state.panes[1].tab = 'a1'; state.agents[1].tab = 'a1'; }
    begin(source, target, y);
    const root = renderFixture(view, state), rows = [...findElement(root, 'workstream-list').children];
    if (valid) {
      assert.equal(view.hoveredDrop.place, y === 1 ? 'before' : 'after');
      if (y === 1) assert.equal(findElement(root, target).children.at(-1).styles.h[0], 2);
      else assert.equal(rows[rows.findIndex(row => row.id === target) + 1].id, 'drop-line');
    } else {
      assert.equal(view.hoveredDrop, null);
      assert.equal(rows.some(row => row.id === 'drop-line'), false);
    }
    view.drop(cx);
    if (!valid) { assert.deepEqual(state.commands, []); assert.deepEqual(state.overlays, []); }
    else if (target.includes('b')) {
      assert.deepEqual(state.overlays[0].props.position, { tab: 'b1', place: y === 1 ? 'before' : 'after' });
    } else {
      assert.deepEqual(state.commands, [{ name: 'tab.move', args: { id: 'a3', index: y === 1 ? 1 : 2 } }]);
    }
  }
});

test('terminal drop lines follow the target and the displayed order follows tabs', () => {
  for (const [target, y] of [['agent-a1', 1], ['terminal-a3', 29]]) {
    const { state, view, begin } = terminalDragFixture();
    begin('agent-a2', target, y);
    const root = renderFixture(view, state), row = findElement(root, target);
    if (y === 1) {
      assert.deepEqual(row.children.at(-1).styles.top, [0]);
      assert.deepEqual(row.children.at(-1).styles.h, [2]);
    } else {
      const rows = findElement(root, 'workstream-list').children;
      assert.equal(rows[rows.findIndex(item => item.id === target) + 1].id, 'drop-line');
    }
  }
  const { state, view } = terminalDragFixture();
  state.spaces[0].tabs = [state.spaces[0].tabs[2], state.spaces[0].tabs[0], state.spaces[0].tabs[1]];
  const ids = [...findElement(renderFixture(view, state), 'workstream-list').children].map(row => row.id);
  assert.ok(ids.indexOf('terminal-a3') < ids.indexOf('agent-a1'), JSON.stringify(ids));
  assert.ok(ids.indexOf('agent-a1') < ids.indexOf('agent-a2'), JSON.stringify(ids));
});

test('same-tab edges swap only adjacent panes in the requested direction', () => {
  for (const [source, target, y, swapped] of [
    ['agent-a2', 'agent-a1', 1, true], ['agent-a1', 'agent-a2', 29, true],
    ['agent-a1', 'agent-a2', 1, false], ['agent-a2', 'agent-a1', 29, false],
    ['agent-a1', 'agent-a1', 1, false],
  ]) {
    const { state, view, begin } = terminalDragFixture();
    state.panes[1].tab = 'a1';
    state.agents[1].tab = 'a1';
    begin(source, target, y);
    view.drop(cx);
    const pane = source === 'agent-a1' ? 'pa1' : 'pa2', destination = target === 'agent-a1' ? 'pa1' : 'pa2';
    assert.deepEqual(state.commands, swapped ? [{ name: 'pane.swap', args: { pane, target: destination } }] : []);
  }
  for (const [source, target, y] of [['agent-a1', 'terminal-a3', 29], ['terminal-a3', 'agent-a1', 1]]) {
    const { state, view, begin } = terminalDragFixture();
    state.panes[1].tab = 'a1'; state.agents[1].tab = 'a1'; state.panes[2].tab = 'a1';
    begin(source, target, y);
    view.drop(cx);
    assert.deepEqual(state.commands, []);
  }
});

test('same-space middle and cross-machine drops do nothing', () => {
  for (const [target, y] of [['agent-a1', 15], ['agent-remote/r1', 1], ['agent-remote/r1', 15], ['agent-remote/r1', 29]]) {
    const { state, view, begin } = terminalDragFixture();
    begin('agent-a2', target, y);
    view.drop(cx);
    assert.deepEqual(state.commands, []);
    assert.deepEqual(state.overlays, []);
  }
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

test("auto-promotion still runs once known contains the live workstreams", async () => {
  const { state, view } = fixture([{ id: 'a', name: 'P: first', machine: null, tabs: [] }, { id: 'b', name: 'P: second', machine: null, tabs: [] }]);
  state.machines = [{ name: null, layout: 'ready' }];
  view.registryReady = false;
  renderFixture(view, state);
  view.registryReady = true;
  const groups = groupSpaces(state.spaces, view.notes, state.shared['workstreams.projects'], state.shared['workstreams.promoted'], state.shared['workstreams.known']);
  await promote(view, state, groups);
  assert.deepEqual(state.commands.map(command => command.args.name), ['P']);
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
  assert.equal(state.overlays[0].height, actions.length * 31 + actions.filter(item => item.divider).length * 9 + 10);
});

test("the longest workstream menu fits its popup without scrolling", () => {
  const { state, view } = fixture([{ id: 'p', name: 'P', machine: null }]);
  const details = { space: state.spaces[0], note: { path: '/vault/a.md', file: 'a' }, project: { name: 'P', note: { path: '/vault/p.md', file: 'p' } },
    projectHeader: true, doneTargets: ['t'], goTo: { label: 'Go to project', id: 'p' } };
  const actions = WorkstreamDialog.prototype.menuItems.call({ menu: 'space', p: details, project: details.project });
  assert.equal(actions.length, 15);
  view.openDialog('space', details);
  assert.equal(state.overlays[0].height, 15 * 31 + 4 * 9 + 10);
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
  state.shared['workstreams.tab'] = 'prs';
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
  assert.ok(ids.includes('pull-row-p-a/b-7'));
  assert.ok(!ids.includes('pull-row-c-a/b-7'));
});

test("main row shows links from both its own note and its project note", () => {
  const spaces = [{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'c', name: 'P: child', machine: null, tabs: [] }];
  const { state, view } = fixture(spaces);
  state.shared['workstreams.tab'] = 'prs';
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
  assert.ok(ids.includes('pull-row-p-a/b-7'));
  assert.ok(ids.includes('pull-row-p-a/b-8'));
  assert.ok(!ids.includes('pull-row-c-a/b-7'));
  assert.ok(!ids.includes('pull-row-c-a/b-8'));
});

test("an idle agent on a PR's branch hears about each new problem once", async () => {
  const { state, view } = fixture([]);
  const sent = [];
  state.hc = async args => { sent.push(args); return { code: 0, stdout: '', stderr: '' }; };
  const pr = { number: 7, title: 'PR', state: 'OPEN', headRefName: 'topic', url: 'https://github.com/a/b/pull/7', statusCheckRollup: [{ name: 'lint', conclusion: 'FAILURE' }] };
  view.repos = { 'a/b': { repo: 'a/b', listFailed: false, pulls: [pr], threads: {} } };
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
  view.repos['a/b'] = { repo: 'a/b', pulls: [], threads: {}, error: 'gh is down', listFailed: true };
  await pass();
  assert.ok(state.shared['workstreams.nudges']['a/b#7'], 'a failed fetch forgets nothing');
  state.shared['workstreams.nudges']['a/b#7'].sent = [];
  view.repos['a/b'] = { repo: 'a/b', listFailed: false, threads: {}, pulls: [{ ...pr, statusCheckRollup: [{ name: 'build', conclusion: 'FAILURE' }] }, { ...pr, state: 'MERGED' }] };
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

test("workstreams without spaces fold, roll up status, and appear in the snapshot and rail", () => {
  const spaces = [{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'c', name: 'P: a: child', machine: null, tabs: [] }];
  const { state, view } = fixture(spaces);
  state.agents = [{ address: 't', space: 'c', status: 'blocked', title: 'agent' }];
  const key = derivedKey('P', 'P: a');
  let root = renderFixture(view, state), row = findElement(root, `space-${key}`);
  assert.ok(row.id);
  assert.equal(row.children.at(-1).children[0], '● needs you');
  assert.ok(findElement(row, `fold-${key}`).id);
  const item = JSON.parse(view.snapshot).workstreams.find(entry => entry.name === 'P: a');
  assert.equal(item.space, null);
  assert.equal(item.status, 'blocked');
  assert.deepEqual(item.agents, []);
  row.handlers.left(press);
  row.handlers.on_click();
  assert.deepEqual(state.shared['workstreams.collapsed'], [key]);
  assert.equal(findElement(renderFixture(view, state), 'space-c'), null);
  row = findElement(renderFixture(view, state, 100), `space-${key}`);
  row.handlers.left(press);
  row.handlers.on_click();
  assert.ok(findElement(renderFixture(view, state, 100), 'space-c'));
  assert.deepEqual(state.commands, []);
});

test("a spaceless workstream drags its descendants as a block", () => {
  const spaces = ['P', 'P: a: x', 'P: a: y', 'P: b'].map((name, index) => ({ id: String(index), name, machine: null, tabs: [] }));
  const { state, view } = fixture(spaces);
  let root = renderFixture(view, state);
  findElement(root, `space-${derivedKey('P', 'P: a')}`).handlers.left(press);
  root.handlers.on_window_mouse_move(dragTo, cx);
  findElement(renderFixture(view, state), 'space-3').handlers.on_mouse_move(over(29), cx);
  view.drop(cx);
  assert.deepEqual(state.commands, [{ name: 'space.move', args: { id: '1', index: 4 } }, { name: 'space.move', args: { id: '2', index: 4 } }]);
});

test("spaces and workstreams without spaces can nest into each other", async () => {
  for (const [source, target, expected] of [
    ['space-3', `space-${derivedKey('P', 'P: a')}`, ['P: a: b']],
    [`space-${derivedKey('P', 'P: a')}`, 'space-3', ['P: b: a: x', 'P: b: a: y']],
  ]) {
    const spaces = ['P', 'P: a: x', 'P: a: y', 'P: b'].map((name, index) => ({ id: String(index), name, machine: null, tabs: [] }));
    const { state, view } = fixture(spaces);
    view.dirs = [];
    let root = renderFixture(view, state);
    findElement(root, source).handlers.left(press);
    root.handlers.on_window_mouse_move(dragTo, cx);
    findElement(renderFixture(view, state), target).handlers.on_mouse_move(over(15), cx);
    state.machines = [{ name: null, layout: 'ready' }];
    let pending;
    view.drop({ notify() {}, spawn(work) { pending = work(); } });
    await pending;
    assert.deepEqual(state.commands.filter(command => command.name === 'space.rename').map(command => command.args.name), expected);
    assert.deepEqual(state.notifications, []);
  }
});

test("an agent dropped on a workstream without a space targets its name", () => {
  const spaces = [{ id: 'p', name: 'P', machine: null, tabs: [{ id: 'tab', panes: 1 }] }, { id: 'c', name: 'P: a: child', machine: null, tabs: [] }];
  const { state, view } = fixture(spaces);
  state.panes = [{ pane: 'pane', tab: 'tab', terminal: 't' }];
  let destination;
  view.openDialog = (menu, details) => { destination = { menu, ...details }; };
  const root = renderFixture(view, state), row = findElement(root, `space-${derivedKey('P', 'P: a')}`);
  view.drag = { terminal: 't', moving: true };
  row.handlers.on_mouse_move(over(15), cx);
  view.drop(cx);
  assert.equal(destination.menu, 'terminal-destination');
  assert.deepEqual(destination.destination, { name: 'P: a', group: 'P', machine: null, withoutSpace: true });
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

function pullFixture(pulls, links = pulls.map(pr => pr.number)) {
  const { state, view } = fixture([{ id: 's', name: 'Task', machine: null, tabs: [] }]);
  state.shared['workstreams.tab'] = 'prs';
  state.machines = [];
  state.shared['workstreams.expanded'] = ['space:s'];
  view.notes = [{ path: '/vault/Task.md', file: 'Task', spaces: ['Task'], links: links.map(number => `https://github.com/a/b/pull/${number}`) }];
  view.registryRevision = undefined;
  view.paneBranches = new Map();
  view.places = {};
  view.repos = { 'a/b': { at: Date.now(), pulls, threads: {} } };
  view.movedPulls = {};
  view.glances = {};
  view.pending = new Set();
  view.jobs = [];
  view.workers = 0;
  view.ghAccounts = new Map();
  view.ghLogins = new Map();
  view.width = 300;
  const render = () => view.render({ notify() {}, spawn() {} });
  return { state, view, render };
}

const graphPull = (number, fields = {}) => ({ number, title: `Pull ${number}`, state: 'OPEN', url: `https://github.com/a/b/pull/${number}`,
  reviewThreads: { nodes: [] }, commits: { nodes: [] }, ...fields });
const graphResponse = pulls => JSON.stringify({ data: { viewer: { login: 'me' }, repository: Object.fromEntries(pulls.map(pr => [`p${pr.number}`, pr])) } });

function assertPullActionIds(node) {
  if (!node || typeof node !== 'object') return;
  if (node.handlers?.on_click || node.handlers?.right) assert.ok(node.id, 'clickable pull elements need an id');
  for (const child of node.children ?? []) assertPullActionIds(child);
}

test('folded and archived pulls open newest-first lists with working menus', () => {
  const originalNow = Date.now;
  Date.now = () => new Date(2026, 11, 3, 17).getTime();
  try {
    const pr = (number, state, date) => ({ number, state, title: `PR#${number}a: title ${number}`,
      [state === 'CLOSED' ? 'closedAt' : 'mergedAt']: date.toISOString(), url: `https://github.com/a/b/pull/${number}` });
    const pulls = [pr(1, 'MERGED', new Date(2026, 11, 3, 16)), pr(2, 'MERGED', new Date(2026, 11, 1, 17)),
      pr(3, 'CLOSED', new Date(2026, 10, 30, 17)), pr(4, 'MERGED', new Date(2026, 10, 20, 17))];
    const { state, view, render } = pullFixture(pulls);
    state.shared['workstreams.prs'] = { 'a/b#4': { space: 's' } };
    let root = render();
    assert.deepEqual([...findElement(root, 'pull-row-s-a/b-1').children].map(child => child.children[0]), ['✅', '1a', 'PR#1a: title 1', 'merged']);
    assert.equal(findElement(root, 'pull-folded-s-a/b').children[0], '✅ 2');
    assert.equal(findElement(root, 'pull-archived-s-a/b').children[0], '🗄 1');
    assertPullActionIds(findElement(root, 'pulls-s-a/b'));
    findElement(root, 'pull-folded-s-a/b').handlers.on_click({}, cx);
    findElement(root, 'pull-archived-s-a/b').handlers.on_click({}, cx);
    root = render();
    const rows = [...findElement(root, 'workstream-list').children].filter(node => node.id?.startsWith('pull-list-s-a/b-'));
    for (const row of rows) assertPullActionIds(row);
    assert.deepEqual(rows.map(row => row.id), ['pull-list-s-a/b-2', 'pull-list-s-a/b-3', 'pull-list-s-a/b-4']);
    assert.deepEqual([...rows[0].children].map(child => child.children[0]), ['2a ✅', 'PR#2a: title 2', 'Dec 1']);
    assert.equal(rows[1].children[0].children[0], '3a ×');
    const calls = [];
    state.exec = async (...args) => { calls.push(args); return { code: 0, stdout: '', stderr: '' }; };
    rows[2].handlers.on_click();
    assert.deepEqual(calls[0], ['open', ['--', 'https://github.com/a/b/pull/4']]);
    let dialog;
    view.openDialog = (kind, args) => { dialog = { kind, args }; };
    rows[2].handlers.right({}, { stop_propagation() {} });
    assert.equal(dialog.kind, 'pull');
    assert.equal(dialog.args.placement.space, 's');
    findElement(root, 'pull-archived-s-a/b').handlers.on_click({}, cx);
    assert.equal(findElement(render(), 'pull-list-s-a/b-4'), null);
  } finally { Date.now = originalNow; }
});

test('a linked pull outside the list is fetched and rendered with its real status and threads', async () => {
  const parent = { number: 1, title: 'Parent', state: 'OPEN', headRefName: 'parent', baseRefName: 'main', url: 'https://github.com/a/b/pull/1' };
  const { state, view, render } = pullFixture([parent], [42]);
  state.exec = async (_command, args) => {
    assert.equal(args[2], 'workstreams-prs');
    return { code: 0, stdout: graphResponse([graphPull(42, { title: 'PR#8.1: linked', headRefName: 'child', baseRefName: 'parent',
      reviewDecision: 'REVIEW_REQUIRED', reviewThreads: { nodes: [
        { isResolved: false, comments: { nodes: [{ author: { login: 'reviewer' } }] } },
      ] } })]), stderr: '' };
  };
  let root = render();
  assert.deepEqual([...findElement(root, 'pull-row-s-a/b-42').children].map(child => child.children[0]), ['·', '#42', 'Linked pull request', '']);
  assert.equal(view.jobs.length, 1);
  const job = view.jobs.shift();
  await job.work();
  view.pending.delete(job.id);
  root = render();
  assert.deepEqual([...findElement(root, 'pull-row-s-a/b-42').children].map(child => child.children[0]), ['✍️', '8.1', 'PR#8.1: linked', 'you']);
  assert.equal(findElement(root, 'pull-row-s-a/b-42').styles.tooltip[0], 'a/b #42: PR#8.1: linked · 1 thread to answer');
  assert.deepEqual([...findElement(root, 'pull-row-s-a/b-1').children].map(child => child.children[0]), ['·', '#1', 'Parent', '']);
  assert.equal(state.badge, '1');
  view.movedPulls['a/b#42'].at -= 90001;
  render();
  assert.equal(view.jobs.length, 0, 'hidden views do not refresh known pulls');
  state.window = { active: true, visible: true };
  // Projects draws no PRs but owns the badge, so even a folded workstream refreshes.
  state.shared['workstreams.tab'] = 'projects';
  state.shared['workstreams.expanded'] = [];
  render();
  assert.equal(view.jobs.length, 1, 'visible pulls refresh after the interval, folded or not');
  view.jobs = [];
  view.pending.clear();
  view.movedPulls['a/b#42'].pr.state = 'MERGED';
  view.requestMovedPulls('a/b', [42], true);
  assert.equal(view.jobs.length, 0, 'terminal pulls stay cached');
});

test('a failed linked lookup keeps the row and shows the GitHub error', async () => {
  const { state, view, render } = pullFixture([], [42]);
  state.exec = async () => ({ code: 1, stdout: '', stderr: 'permission denied' });
  render();
  const job = view.jobs.shift();
  await job.work();
  view.pending.delete(job.id);
  const root = render();
  assert.deepEqual([...findElement(root, 'pull-row-s-a/b-42').children].map(child => child.children[0]), ['·', '#42', 'Linked pull request', '']);
  const rows = [...findElement(root, 'workstream-list').children];
  const error = rows.find(row => row.children[0] === 'GitHub PRs unavailable');
  assert.equal(error.styles.tooltip[0], 'permission denied');
  assert.equal(view.jobs.length, 0);
});

test('failed thread refresh retains the last count for an open linked pull', async () => {
  const { state, view, render } = pullFixture([], [42]);
  state.window = { active: true, visible: true };
  const pr = graphPull(42, { title: 'Linked', reviewThreads: null });
  view.movedPulls['a/b#42'] = { at: Date.now() - 90001, pr, threads: 2 };
  state.exec = async () => ({ code: 1, stdout: JSON.stringify({ data: { viewer: { login: 'me' }, repository: { p42: pr } },
    errors: [{ path: ['repository', 'p42', 'reviewThreads'], message: 'thread query failed' }] }), stderr: 'thread query failed' });
  render();
  const job = view.jobs.shift();
  await job.work();
  view.pending.delete(job.id);
  const root = render();
  assert.deepEqual([...findElement(root, 'pull-row-s-a/b-42').children].map(child => child.children[0]), ['✍️', '#42', 'Linked', 'you']);
  assert.equal(state.badge, '1');
  assert.equal(view.movedPulls['a/b#42'].threads, 2);
  assert.equal(view.movedPulls['a/b#42'].error, 'thread query failed');
});

test('missing linked pulls across workstreams use one batch per repo per refresh', async () => {
  const { state, view, render } = pullFixture([], [41]);
  state.spaces.push({ id: 't', name: 'Other', machine: null, tabs: [] });
  state.shared['workstreams.expanded'].push('space:t');
  view.notes.push({ path: '/vault/Other.md', file: 'Other', spaces: ['Other'], links: [42, 43, 44].map(n => `https://github.com/a/b/pull/${n}`) });
  state.window = { active: true, visible: true };
  const calls = [];
  state.exec = async (_command, args) => {
    calls.push(args);
    const prs = [graphPull(41, { commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ conclusion: 'FAILURE', status: 'COMPLETED' }, { state: 'ERROR' }] } } } }] } }),
      graphPull(42, { reviewThreads: { nodes: [
        { isResolved: false, comments: { nodes: [{ author: { login: 'Reviewer' } }] } },
        { isResolved: false, comments: { nodes: [{ author: { login: 'ME' } }] } },
        { isResolved: true, comments: { nodes: [{ author: { login: 'Reviewer' } }] } },
      ] } }), graphPull(43, { state: 'MERGED', mergedAt: new Date().toISOString() }), graphPull(44, { state: 'CLOSED' })];
    return { code: 0, stdout: graphResponse(prs), stderr: '' };
  };
  render();
  assert.equal(view.jobs.length, 1);
  let job = view.jobs.shift();
  await job.work();
  view.pending.delete(job.id);
  assert.equal(calls.length, 1);
  assert.match(calls[0][6], /p41:pullRequest\(number:41\)/);
  assert.match(calls[0][6], /p42:pullRequest\(number:42\)/);
  assert.match(calls[0][6], /p43:pullRequest\(number:43\)/);
  assert.match(calls[0][6], /p44:pullRequest\(number:44\)/);
  let root = render();
  assert.deepEqual([...findElement(root, 'pull-row-s-a/b-41').children].map(child => child.children[0]), ['🔴', '#41', 'Pull 41', 'CI']);
  assert.deepEqual(view.movedPulls['a/b#41'].pr.statusCheckRollup, [{ conclusion: 'FAILURE', status: 'COMPLETED' }, { state: 'ERROR' }]);
  assert.deepEqual([...findElement(root, 'pull-row-t-a/b-42').children].map(child => child.children[0]), ['✍️', '#42', 'Pull 42', 'you']);
  assert.equal(state.badge, '1');
  for (const number of [41, 42, 43, 44]) view.movedPulls[`a/b#${number}`].at -= 90001;
  render();
  assert.equal(view.jobs.length, 1);
  job = view.jobs.shift();
  await job.work();
  view.pending.delete(job.id);
  assert.equal(calls.length, 2);
  assert.match(calls[1][6], /p41:pullRequest\(number:41\)/);
  assert.match(calls[1][6], /p42:pullRequest\(number:42\)/);
  assert.doesNotMatch(calls[1][6], /p43:pullRequest/);
  assert.doesNotMatch(calls[1][6], /p44:pullRequest/);
});

test('a failed repo list does not trigger linked pull lookups', async () => {
  const { state, view, render } = pullFixture([], [41, 42, 43]);
  delete view.repos['a/b'];
  view.loginFor = async () => 'me';
  const calls = [];
  let recovered = false;
  state.exec = async (_command, args) => {
    calls.push(args);
    return recovered ? { code: 0, stdout: JSON.stringify([[], [], { data: { search: { nodes: [] } } }]), stderr: '' }
      : { code: 1, stdout: '[null,null,null]', stderr: 'authentication failed' };
  };
  render();
  assert.equal(view.jobs.length, 1);
  let job = view.jobs.shift();
  await job.work();
  view.pending.delete(job.id);
  const root = render();
  assert.equal(calls.length, 1);
  assert.equal(view.jobs.length, 0);
  assert.deepEqual([...findElement(root, 'pull-row-s-a/b-41').children].map(child => child.children[0]), ['·', '#41', 'Linked pull request', '']);
  const error = [...findElement(root, 'workstream-list').children].find(row => row.children[0] === 'GitHub PRs unavailable');
  assert.equal(error.styles.tooltip[0], 'authentication failed');
  recovered = true;
  state.window = { active: true, visible: true };
  view.repos['a/b'].at -= 90001;
  render();
  job = view.jobs.shift();
  await job.work();
  view.pending.delete(job.id);
  render();
  assert.equal(view.jobs.length, 1, 'lookups resume after the list succeeds');
  assert.equal(view.jobs[0].id, 'moved:a/b');
});

test('an alias error keeps other pull results and retries only the failed alias', async () => {
  const { state, view, render } = pullFixture([], [41, 42]);
  state.window = { active: true, visible: true };
  state.exec = async () => ({ code: 1, stdout: JSON.stringify({ data: { viewer: { login: 'me' }, repository: { p41: graphPull(41), p42: null } },
    errors: [{ path: ['repository', 'p42'], message: 'not found' }] }), stderr: 'not found' });
  render();
  const job = view.jobs.shift();
  await job.work();
  view.pending.delete(job.id);
  const root = render();
  assert.equal(findElement(root, 'pull-row-s-a/b-41').styles.tooltip[0], 'a/b #41: Pull 41');
  assert.equal(findElement(root, 'pull-row-s-a/b-42').styles.tooltip[0], 'a/b #42: Linked pull request');
  assert.equal(view.movedPulls['a/b#42'].error, 'not found');
  assert.equal(view.jobs.length, 0);
  view.movedPulls['a/b#42'].at -= 90001;
  let query;
  state.exec = async (_command, args) => { query = args[6]; return { code: 0, stdout: graphResponse([graphPull(42)]), stderr: '' }; };
  render();
  const retry = view.jobs.shift();
  await retry.work();
  view.pending.delete(retry.id);
  assert.match(query, /p42:pullRequest\(number:42\)/);
  assert.doesNotMatch(query, /p41:pullRequest/);
  assert.equal(findElement(render(), 'pull-row-s-a/b-42').styles.tooltip[0], 'a/b #42: Pull 42');
});

function inboxFixture(spaces = []) {
  const { state, view } = fixture(spaces);
  state.shared['workstreams.tab'] = 'prs';
  state.machines = [];
  state.window = { active: true, visible: true };
  view.registryRevision = undefined;
  view.paneBranches = new Map();
  view.placeVersions = new Map();
  view.places = {};
  view.repos = {};
  view.movedPulls = {};
  view.searchPulls = new Map();
  view.glances = {};
  view.pending = new Set();
  view.jobs = [];
  view.workers = 0;
  view.ghAccounts = new Map();
  view.nudgeAgents = false;
  view.width = 300;
  const render = () => view.render({ notify() {}, spawn() {} });
  return { state, view, render };
}

const searchPull = (number, fields = {}) => graphPull(number, {
  repository: { nameWithOwner: 'A/B' }, headRefName: `branch-${number}`, baseRefName: 'main',
  updatedAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(), ...fields,
});
const searchResponse = pulls => JSON.stringify({ data: { viewer: { login: 'Me' }, search: { nodes: pulls } } });
const searchRecord = (pulls, threads = {}) => ({ at: Date.now(), error: null, pulls: pulls.map(pr => {
  const { repository, reviewThreads, commits, ...rest } = pr;
  return { repo: repository.nameWithOwner, pr: { ...rest, statusCheckRollup: [] }, threads: threads[pr.number] ?? 0 };
}) });

test("a note on a workstream without a space places its PR and ticket", () => {
  const { state, view, render } = inboxFixture([{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'c', name: 'P: a: child', machine: null, tabs: [] }]);
  const key = derivedKey('P', 'P: a');
  view.notes = [{ path: '/a.md', file: 'a', spaces: ['P: a'], links: ['https://github.com/a/b/pull/1'], link: 'https://datadoghq.atlassian.net/browse/CLOUDA-1' }];
  const prs = [searchPull(1), searchPull(2)];
  view.repos['a/b'] = { at: Date.now(), pulls: searchRecord(prs).pulls.map(entry => entry.pr), threads: {} };
  view.searchPulls.set('first', searchRecord(prs));
  state.shared['workstreams.tab'] = 'projects';
  let root = render();
  assert.ok(findElement(root, `ticket-space-${key}-CLOUDA-1`));
  const entry = JSON.parse(view.snapshot).workstreams.find(item => item.name === 'P: a');
  assert.equal(entry.space, null);
  assert.deepEqual(entry.pulls.map(pr => pr.number), [1]);
  assert.equal(entry.tickets[0].key, 'CLOUDA-1');
  state.shared['workstreams.tab'] = 'prs';
  root = render();
  assert.ok(findElement(root, `prs-space-${key}`));
  assert.ok(findElement(root, `pull-row-${key}-a/b-1`));
  assert.equal(findElement(root, 'pull-row-no-workstream-a/b-1'), null);
  assert.ok(findElement(root, 'pull-row-no-workstream-a/b-2'));
  assertPullActionIds(findElement(root, `prs-space-${key}`));
  findElement(root, `prs-space-${key}`).handlers.right({}, { stop_propagation() {} });
  const details = state.overlays.at(-1).props;
  WorkstreamDialog.prototype.choose.call({ p: details, space: details.space, project: details.project, close() {} }, 'see-prs', cx);
  assert.deepEqual(state.shared['workstreams.prsFilter'], { workstream: key, reveal: true });
  root = render();
  assert.ok(findElement(root, `pull-row-${key}-a/b-1`));
  assert.equal(findElement(root, 'no-workstream'), null);
});

test("an offline remembered workstream retains its note, ticket, and placed PR", () => {
  const { state, view, render } = inboxFixture([{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'ws/a', name: 'P: a', machine: 'ws', tabs: [] }]);
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  view.notes = [{ path: '/a.md', file: 'a', spaces: ['P: a'], links: [], link: 'https://datadoghq.atlassian.net/browse/CLOUDA-1' }];
  const prs = [searchPull(1)];
  view.repos['a/b'] = { at: Date.now(), pulls: searchRecord(prs).pulls.map(entry => entry.pr), threads: {} };
  state.shared['workstreams.prs'] = { 'a/b#1': { space: 'ws/a' } };
  render();
  state.spaces = [state.spaces[0]];
  state.machines[1].layout = 'unavailable';
  render();
  const entry = JSON.parse(view.snapshot).workstreams.find(item => item.name === 'P: a');
  assert.equal(entry.space, null);
  assert.equal(entry.offline, true);
  assert.equal(entry.note, '/a.md');
  assert.equal(entry.tickets[0].key, 'CLOUDA-1');
  assert.deepEqual(entry.pulls.map(pr => pr.number), [1]);
});


test('spaceless workstreams appear and are selectable in every workstream picker', () => {
  const spaces = [{ id: 'p', name: 'P', machine: null, tabs: [{ id: 'tab', panes: 2 }] }, { id: 'c', name: 'P: a: child', machine: null, tabs: [] }];
  const { state, view } = fixture(spaces);
  state.panes = [{ pane: 'pane', tab: 'tab', terminal: 'agent' }, { pane: 'shell', tab: 'tab', terminal: 'shell' }];
  const pick = (kind, terminal) => {
    view.openDialog(kind === 'parent' ? 'new-workstream' : kind === 'terminal' ? 'terminal-pick' : 'pr-space', { terminal });
    const p = state.overlays.at(-1).props;
    const dialog = { p, alive: () => true, at: 0, inputFor() { this.input = { value: () => '' }; },
      filtered: WorkstreamDialog.prototype.filtered, prompt(kind) { this.prompted = kind; },
      requestTerminalMove(destination) { this.destination = destination; }, placePr(placement) { this.placement = placement; } };
    WorkstreamDialog.prototype.pick.call(dialog, kind, { notify() {} });
    dialog.at = dialog.choices.findIndex(choice => choice.space?.withoutSpace && choice.space.name === 'P: a');
    assert.ok(dialog.at >= 0);
    WorkstreamDialog.prototype.submit.call(dialog, {});
    return dialog;
  };
  const parent = pick('parent');
  assert.equal(parent.prompted, 'new');
  assert.equal(parent.p.parent, 'P: a');
  for (const terminal of ['agent', 'shell']) {
    const dialog = pick('terminal', terminal);
    assert.equal(dialog.destination.name, 'P: a');
    assert.equal(dialog.destination.workstream.group, 'P');
  }
  assert.deepEqual(pick('pr-space').placement, { space: derivedKey('P', 'P: a'), workstream: { name: 'P: a', group: 'P', machine: null } });
});

test('dragging onto a same-named parent in another project moves the subtree without renaming', async () => {
  const spaces = ['P', 'P: a: x', 'Q', 'P: a: y'].map((name, i) => ({ id: String(i), name, machine: null, tabs: [] }));
  const { state, view } = fixture(spaces);
  state.shared['workstreams.projects'] = { '3': 'Q' };
  view.dirs = [];
  let root = renderFixture(view, state);
  findElement(root, 'space-1').handlers.left(press);
  root.handlers.on_window_mouse_move(dragTo, cx);
  findElement(renderFixture(view, state), `space-${derivedKey('Q', 'P: a')}`).handlers.on_mouse_move(over(15), cx);
  state.machines = [{ name: null, layout: 'ready' }];
  let pending;
  view.drop({ notify() {}, spawn(work) { pending = work(); } });
  await pending;
  assert.equal(state.shared['workstreams.projects']['1'], 'Q');
  assert.equal(state.commands.filter(command => command.name === 'space.rename').length, 0);
});

test('a matching prefix in another project is not a descendant of the dragged subtree', async () => {
  const spaces = ['P', 'P: a: x', 'Q', 'P: a: branch: y'].map((name, i) => ({ id: String(i), name, machine: null, tabs: [] }));
  const { state, view } = fixture(spaces);
  state.shared['workstreams.projects'] = { '3': 'Q' };
  view.dirs = [];
  let root = renderFixture(view, state);
  findElement(root, `space-${derivedKey('P', 'P: a')}`).handlers.left(press);
  root.handlers.on_window_mouse_move(dragTo, cx);
  findElement(renderFixture(view, state), `space-${derivedKey('Q', 'P: a: branch')}`).handlers.on_mouse_move(over(15), cx);
  state.machines = [{ name: null, layout: 'ready' }];
  let pending;
  view.drop({ notify() {}, spawn(work) { pending = work(); } });
  await pending;
  assert.deepEqual(state.commands.filter(command => command.name === 'space.rename').map(command => command.args.name), ['P: a: branch: a: x']);
  assert.equal(state.shared['workstreams.projects']['1'], 'Q');
});

test('clicking a later spaceless row selects that row in every picker', () => {
  fixture([]);
  const spaces = [{ name: 'P: one', group: 'P', withoutSpace: true }, { name: 'P: two', group: 'P', withoutSpace: true }, { name: 'P: two', group: 'Q', withoutSpace: true }];
  for (const pickKind of ['terminal', 'parent', 'pr-space']) {
    const choices = spaces.map(space => ({ label: space.name, group: space.group, space }));
    const dialog = { view: 'picker', pickKind, choices, at: 0, input: { value: () => '' }, handle: {}, scroll: {},
      filtered: WorkstreamDialog.prototype.filtered, submit() { this.selected = this.choices[this.at].space; } };
    const root = WorkstreamDialog.prototype.render.call(dialog);
    const list = findElement(root, 'workstreams-choices');
    const key = derivedKey('Q', 'P: two');
    assert.ok(list.keys.includes(key));
    list.handlers.on_item_click(key, {});
    assert.equal(dialog.selected, spaces[2]);
  }
});

test('PR placements survive note registry loading before they are reconciled', () => {
  for (const initial of ['derived', 'closed-space']) {
    const { state, view, render } = inboxFixture([{ id: 'c', name: 'P: parent: child', machine: null, tabs: [] }]);
    state.machines = [{ name: null, layout: 'ready' }];
    view.registryReady = false;
    const key = derivedKey('Project', 'P: parent');
    const placement = { space: initial === 'derived' ? key : 'closed-id', workstream: { name: 'P: parent', group: 'Project' } };
    state.shared['workstreams.prs'] = { 'a/b#1': placement };
    render();
    assert.deepEqual(state.shared['workstreams.prs']['a/b#1'], placement);
    view.notes = [{ type: 'project-index', file: 'Project', prefix: 'P', spaces: [], links: [] }];
    view.registryReady = true;
    render();
    assert.equal(state.shared['workstreams.prs']['a/b#1'].space, key);
  }
});

test('same-named workstreams in different projects have independent rows, filters and PR placements', () => {
  const spaces = ['P', 'P: a: x', 'Q', 'P: a: y'].map((name, i) => ({ id: String(i), name, machine: null, tabs: [] }));
  const { state, view, render } = inboxFixture(spaces);
  state.shared['workstreams.projects'] = { '3': 'Q' };
  const p = derivedKey('P', 'P: a'), q = derivedKey('Q', 'P: a');
  state.shared['workstreams.prs'] = { 'a/b#1': { space: q }, 'a/b#3': { space: p } };
  view.notes = [{ path: '/a.md', file: 'a', spaces: ['P: a'], links: ['https://github.com/a/b/pull/2'] }];
  const prs = [searchPull(1), searchPull(2), searchPull(3)];
  view.repos['a/b'] = { at: Date.now(), pulls: searchRecord(prs).pulls.map(entry => entry.pr), threads: {} };
  view.searchPulls.set('first', searchRecord(prs));
  let root = render();
  assert.ok(findElement(root, `prs-space-${p}`));
  assert.ok(findElement(root, `prs-space-${q}`));
  assert.ok(findElement(root, `pull-row-${q}-a/b-1`));
  assert.equal(findElement(root, `pull-row-${p}-a/b-1`), null);
  assert.ok(findElement(root, 'pull-row-no-workstream-a/b-2'));
  findElement(root, `prs-space-${q}`).handlers.right({}, { stop_propagation() {} });
  const details = state.overlays.at(-1).props;
  assert.equal(details.currentProject, 'Q');
  WorkstreamDialog.prototype.choose.call({ p: details, space: details.space, project: details.project, close() {} }, 'see-prs', cx);
  root = render();
  assert.ok(findElement(root, `prs-space-${q}`));
  assert.equal(findElement(root, `prs-space-${p}`), null);
});

test('manual PR placement survives closing and recreating a workstream', () => {
  const spaces = [{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'a', name: 'P: a', machine: null, tabs: [] }, { id: 'c', name: 'P: a: child', machine: null, tabs: [] }];
  const { state, view, render } = inboxFixture(spaces);
  state.machines = [{ name: null, layout: 'ready' }];
  state.shared['workstreams.prs'] = { 'a/b#1': { space: 'a' } };
  const prs = [searchPull(1)];
  view.repos['a/b'] = { at: Date.now(), pulls: searchRecord(prs).pulls.map(entry => entry.pr), threads: {} };
  view.searchPulls.set('first', searchRecord(prs));
  render();
  state.spaces = state.spaces.filter(space => space.id !== 'a');
  const key = derivedKey('P', 'P: a');
  let root = render();
  assert.equal(state.shared['workstreams.prs']['a/b#1'].space, key);
  assert.ok(findElement(root, `pull-row-${key}-a/b-1`));
  assert.equal(findElement(root, 'pull-row-no-workstream-a/b-1'), null);
  state.spaces.push({ id: 'new', name: 'P: a', machine: null, tabs: [] });
  root = render();
  assert.equal(state.shared['workstreams.prs']['a/b#1'].space, 'new');
  assert.ok(findElement(root, 'pull-row-new-a/b-1'));
});
async function runInboxJobs(view) {
  while (view.jobs.length) {
    const job = view.jobs.shift();
    await job.work();
    view.pending.delete(job.id);
  }
}

test('one search per account is single-flight, deduplicated, and retains results on failure', async () => {
  const originalNow = Date.now;
  let now = new Date(2026, 11, 3, 12).getTime();
  Date.now = () => now;
  try {
    const { state, view, render } = inboxFixture();
    view.ghAccounts = new Map([['a', 'first'], ['b', 'first'], ['c', 'second']]);
    const calls = [];
    let failing = false;
    state.exec = async (command, args) => {
      calls.push({ command, args });
      assert.equal(args[2], 'workstreams-search');
      assert.match(args[1], /set \+x/);
      assert.match(args[1], /GH_PROMPT_DISABLED=1/);
      assert.match(args[1], /GH_TOKEN="\$\(gh auth token --user "\$1"\)"/);
      assert.doesNotMatch(JSON.stringify(args), /secret-token/);
      assert.match(args[4], /search\(type: ISSUE, query: "is:pr is:open author:@me archived:false", first: 100\)/);
      assert.match(args[4], /reviewThreads\(first:100\)/);
      assert.equal([...args[4]].filter(char => char === '{').length, [...args[4]].filter(char => char === '}').length, 'GraphQL selections are balanced');
      if (failing && args[3] === 'first') return { code: 1, stdout: '', stderr: 'network down' };
      const pr = searchPull(1, { reviewThreads: { nodes: [
        { isResolved: false, comments: { nodes: [{ author: { login: 'Reviewer' } }] } },
        { isResolved: false, comments: { nodes: [{ author: { login: 'ME' } }] } },
        { isResolved: true, comments: { nodes: [{ author: { login: 'Reviewer' } }] } },
      ] }, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ name: 'lint', conclusion: 'FAILURE' }] } } } }] } });
      return { code: 0, stdout: searchResponse([args[3] === 'second' ? { ...pr, repository: { nameWithOwner: 'a/b' } } : pr]), stderr: '' };
    };
    render();
    render();
    assert.equal(view.jobs.length, 2);
    await runInboxJobs(view);
    let root = render();
    assert.equal(calls.length, 2);
    assert.deepEqual(calls.map(call => call.args[3]), ['first', 'second']);
    assert.equal(findElement(root, 'no-workstream').children[2].children[0], '1');
    assert.deepEqual([...findElement(root, 'pull-row-no-workstream-a/b-1').children].map(child => child.children[0]), ['✍️', '#1', 'Pull 1', 'you']);
    assert.equal(state.badge, '1');
    assert.equal(view.searchPulls.get('first').pulls[0].threads, 1);
    assert.equal(view.searchPulls.get('first').pulls[0].pr.statusCheckRollup[0].name, 'lint');
    now += 299999;
    render();
    assert.equal(view.jobs.length, 0);
    now++;
    failing = true;
    render();
    await runInboxJobs(view);
    root = render();
    assert.equal(calls.length, 4);
    assert.ok(findElement(root, 'pull-row-no-workstream-a/b-1'));
    assert.equal(findElement(root, 'unfiled-error').styles.tooltip[0], 'network down');
    assert.equal(view.jobs.length, 0, 'failure does not trigger per-PR lookups');
    assert.equal(state.badge, '1');
    now += 300000;
    failing = false;
    render();
    await runInboxJobs(view);
    assert.equal(findElement(render(), 'unfiled-error'), null);
  } finally { Date.now = originalNow; }
});

test('placement is computed for folded rows, project notes, overrides, remote branches and large stacks', () => {
  const originalNow = Date.now;
  Date.now = () => new Date(2026, 11, 3, 12).getTime();
  try {
    const { state, view, render } = inboxFixture([
      { id: 'p', name: 'P', machine: null, tabs: [] },
      { id: 'c', name: 'P: child', machine: 'ws', tabs: [{ id: 'tab' }] },
      { id: 't', name: 'Task', machine: null, tabs: [] },
    ]);
    state.shared['workstreams.collapsed'] = ['P'];
    state.shared['workstreams.prs'] = { 'a/b#3': { space: 't' } };
    state.panes = [{ pane: 'pane', terminal: 'ws/t1', tab: 'tab', cwd: '/repo', branch: 'branch-4' }];
    view.places[JSON.stringify(['ws', '/repo'])] = { at: Date.now(), repo: 'a/B', branch: 'branch-4', root: '/repo' };
    view.notes = [
      { path: '/P.md', file: 'P', type: 'project-index', spaces: [], links: ['https://github.com/A/b/pull/2'] },
      { path: '/child.md', file: 'child', spaces: ['P: child'], links: ['https://github.com/a/B/pull/1'] },
    ];
    const prs = Array.from({ length: 10 }, (_, index) => searchPull(index + 1));
    prs[4].baseRefName = 'branch-4';
    prs[5].updatedAt = new Date(2026, 10, 1, 12).toISOString();
    view.notes[1].links.push('https://github.com/A/B/pull/6');
    // The repo's own list agrees with search about what's open.
    view.repos['a/b'] = { at: Date.now(), pulls: searchRecord(prs).pulls.map(entry => entry.pr), threads: {} };
    view.searchPulls.set('first', searchRecord(prs));
    let root = render();
    for (const number of [1, 2, 3, 4, 5, 6]) assert.equal(findElement(root, `pull-row-no-workstream-a/b-${number}`), null);
    assert.equal(findElement(root, 'no-workstream').children[2].children[0], '4');
    assert.ok(findElement(root, 'pull-row-no-workstream-a/b-7'));
    view.width = 80;
    root = render();
    assert.equal(findElement(root, 'no-workstream'), null);
  } finally { Date.now = originalNow; }
});

test('unfiled rows retain archive, menus and persisted folding', () => {
  const originalNow = Date.now;
  Date.now = () => new Date(2026, 11, 3, 12).getTime();
  try {
    const { state, view, render } = inboxFixture();
    const prs = Array.from({ length: 8 }, (_, i) => searchPull(i + 1, { title: `PR#${i + 1}.1: title ${i + 1}` }));
    prs[1].baseRefName = prs[0].headRefName;
    prs[6].reviewDecision = 'CHANGES_REQUESTED';
    prs[7].updatedAt = new Date(2026, 10, 19, 11).toISOString();
    prs[7].reviewDecision = 'CHANGES_REQUESTED';
    view.searchPulls.set('first', searchRecord(prs, { 3: 1, 8: 3 }));
    let root = render();
    assert.equal(findElement(root, 'no-workstream').children[2].children[0], '7');
    assert.equal(state.badge, '2');
    assert.equal(findElement(root, 'pull-archived-no-workstream-a/b').children[0], '🗄 1');
    findElement(root, 'pull-archived-no-workstream-a/b').handlers.on_click({}, cx);
    root = render();
    const row = findElement(root, 'pull-row-no-workstream-a/b-2');
    assert.deepEqual([...row.children].map(child => child.children[0]), ['⛓', '2.1', 'PR#2.1: title 2', 'PR below']);
    assertPullActionIds(row);
    const archive = findElement(root, 'pull-list-no-workstream-a/b-8');
    assert.deepEqual([...archive.children].map(child => child.children[0]), ['8.1 ✍️', 'PR#8.1: title 8', 'Nov 19']);
    let menu;
    view.openDialog = (kind, args) => { menu = { kind, args }; };
    row.handlers.right({}, { stop_propagation() {} });
    assert.equal(menu.kind, 'pull');
    assert.equal(menu.args.pr.number, 2);
    assert.equal(menu.args.space, null);
    const items = WorkstreamDialog.prototype.menuItems.call({ menu: 'pull', p: menu.args });
    assert.ok(items.some(item => item.label === 'Move to workstream…'));
    assert.ok(items.some(item => item.label === 'Move to project…'));
    state.shared['workstreams.prs'] = { 'a/b#2': { project: 'Filed' } };
    root = render();
    assert.equal(findElement(root, 'pull-row-no-workstream-a/b-2'), null);
    findElement(root, 'no-workstream').handlers.on_click();
    root = render();
    assert.equal(findElement(root, 'unfiled-repo-a/b'), null);
    assert.equal(state.badge, '2', 'folding does not hide attention');
    assert.ok(state.shared['workstreams.prsCollapsed'].includes('\u0000unfiled'));
    view.width = 80;
    render();
    assert.equal(state.badge, '2', 'rail mode still counts unfiled PRs needing attention');
  } finally { Date.now = originalNow; }
});

test('a project note without a main space places its links, and an empty inbox is hidden', t => {
  t.mock.method(Date, 'now', () => new Date(2026, 11, 3, 12).getTime());
  const { view, render } = inboxFixture();
  view.notes = [{ path: '/P.md', file: 'P', type: 'project-index', spaces: [], links: ['https://github.com/a/b/pull/1'] }];
  view.repos['a/b'] = { at: Date.now(), pulls: [], threads: {} };
  view.searchPulls.set('first', searchRecord([searchPull(1)]));
  const root = render();
  assert.ok(findElement(root, 'pull-row-project-P-a/b-1'));
  assert.equal(findElement(root, 'no-workstream'), null);
});

test('a large workstream places its PRs and adding a note files the remainder', () => {
  const originalNow = Date.now;
  Date.now = () => new Date(2026, 11, 3, 12).getTime();
  try {
    const { state, view, render } = inboxFixture([{ id: 's', name: 'Task', machine: null, tabs: [] }]);
    state.shared['workstreams.expanded'] = ['space:s'];
    const prs = Array.from({ length: 8 }, (_, i) => searchPull(i + 1));
    view.notes = [{ path: '/Task.md', file: 'Task', spaces: ['Task'], links: prs.slice(0, 7).map(pr => pr.url) }];
    view.repos['a/b'] = { at: Date.now(), pulls: [], threads: {} };
    view.searchPulls.set('first', searchRecord(prs));
    let root = render();
    for (let number = 1; number <= 7; number++) assert.ok(findElement(root, `pull-row-s-a/b-${number}`));
    assert.equal(findElement(root, 'no-workstream').children[2].children[0], '1');
    assert.ok(findElement(root, 'pull-row-no-workstream-a/b-8'));
    for (let number = 1; number <= 7; number++) assert.equal(findElement(root, `pull-row-no-workstream-a/b-${number}`), null);
    view.notes[0].links.push(prs[7].url);
    root = render();
    assert.equal(findElement(root, 'no-workstream'), null);
  } finally { Date.now = originalNow; }
});

test('search results fill gaps on placed rows but never shadow fresher lookups', t => {
  t.mock.method(Date, 'now', () => new Date(2026, 11, 3, 12).getTime());
  const { state, view, render } = pullFixture([], [42, 43]);
  state.window = { active: true, visible: true };
  view.searchPulls = new Map([['first', searchRecord([searchPull(42), searchPull(43)], { 42: 2, 43: 1 })]]);
  view.movedPulls['a/b#42'] = { at: Date.now(), pr: graphPull(42, { state: 'CLOSED' }), threads: 0 };
  let root = render();
  // The lookup says closed; the older search still says open with threads. The lookup wins.
  assert.equal(findElement(root, 'pull-row-s-a/b-42').children[0].children[0], '×');
  // A complete open list omits #43, so it still gets looked up.
  assert.equal(findElement(root, 'pull-row-s-a/b-43').children[0].children[0], '·');
  assert.ok(view.jobs.some(job => job.id === 'moved:a/b'));
  assert.equal(state.badge, '');
  // When the repo list fails, search fills the gap.
  view.repos['a/b'].listFailed = true;
  root = render();
  assert.equal(findElement(root, 'pull-row-s-a/b-42').children[0].children[0], '×');
  assert.equal(findElement(root, 'pull-row-s-a/b-43').children[0].children[0], '✍️');
  assert.equal(state.badge, '1');
});

test('the inbox header ignores the click that ends a drag, and its error folds away', () => {
  const { state, view, render } = inboxFixture();
  view.searchPulls.set('first', { at: Date.now(), error: 'rate limited', pulls: [] });
  let root = render();
  assert.ok(findElement(root, 'unfiled-error'));
  view.suppressClick = true;
  findElement(root, 'no-workstream').handlers.on_click({}, {});
  assert.equal(view.suppressClick, false);
  assert.ok(!(state.shared['workstreams.prsCollapsed'] ?? []).includes('\u0000unfiled'));
  findElement(root, 'no-workstream').handlers.on_click({}, {});
  root = render();
  assert.equal(findElement(root, 'unfiled-error'), null);
  assert.ok(findElement(root, 'no-workstream'));
});

const listIds = root => [...findElement(root, 'workstream-list').children].map(node => node.id);

test('the header switches between Projects and PRs and keeps the choice in shared state', () => {
  const originalNow = Date.now;
  Date.now = () => new Date(2026, 11, 3, 17).getTime();
  try {
    const { state, view, render } = pullFixture([
      { number: 1, title: 'PR#1: first', state: 'OPEN', headRefName: 'one', baseRefName: 'main', reviewDecision: 'REVIEW_REQUIRED', url: 'https://github.com/a/b/pull/1' },
      { number: 2, title: 'Second', state: 'MERGED', mergedAt: new Date(2026, 11, 1, 17).toISOString(), url: 'https://github.com/a/b/pull/2' },
    ]);
    delete state.shared['workstreams.tab'];
    let root = render();
    assert.equal(findElement(root, 'github').children[0], 'GitHub');
    assert.deepEqual(findElement(root, 'tab-projects').styles.bg, ['selected']);
    findElement(root, 'tab-projects').handlers.on_click({}, cx);
    assert.equal(state.shared['workstreams.tab'], undefined, 'the selected tab does nothing');
    findElement(root, 'tab-prs').handlers.on_click({}, cx);
    assert.equal(state.shared['workstreams.tab'], 'prs');
    root = render();
    assert.deepEqual(findElement(root, 'tab-prs').styles.bg, ['selected']);
    assert.equal(findElement(root, 'space-s'), null);
    assert.deepEqual(listIds(root), ['prs-group-s', 'pull-row-s-a/b-1', 'pulls-s-a/b']);
    assert.deepEqual([...findElement(root, 'pull-row-s-a/b-1').children].map(child => child.children[0]), ['👀', '1', 'PR#1: first', 'review']);
    // The merged PR is two working days old, so it sits in ✅.
    assert.equal(findElement(root, 'pull-folded-s-a/b').children[0], '✅ 1');
    findElement(root, 'pull-folded-s-a/b').handlers.on_click({}, cx);
    assert.ok(findElement(render(), 'pull-list-s-a/b-2'));
    // The rail has no room for tabs and keeps showing Projects.
    view.width = 80;
    root = render();
    assert.equal(findElement(root, 'tab-prs'), null);
    assert.ok(findElement(root, 'space-s'));
    assert.equal(findElement(root, 'github').children[0], 'G');
    view.width = 300;
    findElement(render(), 'tab-projects').handlers.on_click({}, cx);
    assert.equal(state.shared['workstreams.tab'], 'projects');
  } finally { Date.now = originalNow; }
});

test('the PRs tab places every PR where Projects does, once, with No workstream at the bottom', () => {
  const originalNow = Date.now;
  Date.now = () => new Date(2026, 11, 3, 12).getTime();
  try {
    const { state, view, render } = inboxFixture([
      { id: 'p', name: 'P', machine: null, tabs: [] },
      { id: 'c', name: 'P: child', machine: null, tabs: [] },
      { id: 't', name: 'Task', machine: null, tabs: [] },
    ]);
    // P is folded, which hides its child workstream in Projects; #3 is moved to the task.
    state.shared['workstreams.collapsed'] = ['P'];
    state.shared['workstreams.prs'] = { 'a/b#3': { space: 't' } };
    view.notes = [
      { path: '/P.md', file: 'P', type: 'project-index', spaces: [], links: ['https://github.com/a/b/pull/2'] },
      { path: '/child.md', file: 'child', spaces: ['P: child'], links: ['https://github.com/a/b/pull/1', 'https://github.com/a/b/pull/3'] },
    ];
    const prs = Array.from({ length: 5 }, (_, index) => searchPull(index + 1));
    view.repos['a/b'] = { at: Date.now(), pulls: searchRecord(prs).pulls.map(entry => entry.pr), threads: {} };
    view.searchPulls.set('first', searchRecord(prs));
    state.shared['workstreams.tab'] = 'projects';
    let root = render();
    const placement = JSON.parse(view.snapshot);
    assert.equal(findElement(root, 'pull-row-c-a/b-1'), null);
    assert.equal(findElement(root, 'no-workstream'), null);
    state.shared['workstreams.tab'] = 'prs';
    root = render();
    assert.deepEqual(JSON.parse(view.snapshot), placement);
    const ids = listIds(root);
    assert.deepEqual(ids, ['prs-group-p', 'pull-row-p-a/b-2', 'prs-space-c', 'pull-row-c-a/b-1', 'prs-group-t', 'pull-row-t-a/b-3',
      'no-workstream', 'unfiled-repo-a/b', 'pull-row-no-workstream-a/b-4', 'pull-row-no-workstream-a/b-5']);
    for (const workstream of placement.workstreams) {
      assert.deepEqual(ids.filter(id => id.startsWith(`pull-row-${workstream.space}-`)).map(id => Number(id.split('-').pop())),
        workstream.pulls.map(pr => pr.number));
    }
    assert.equal(findElement(root, 'no-workstream').children[2].children[0], '2');
  } finally { Date.now = originalNow; }
});

test('PRs tab rows open on GitHub, ignore the click that ends a drag, and open the PR menu', () => {
  const { state, view, render } = pullFixture([{ number: 7, title: 'Seven', state: 'OPEN', headRefName: 'x', baseRefName: 'main', url: 'https://github.com/a/b/pull/7' }]);
  state.shared['workstreams.tab'] = 'prs';
  const root = render();
  assertPullActionIds(findElement(root, 'workstream-list'));
  const calls = [];
  state.exec = async (...args) => { calls.push(args); return { code: 0, stdout: '', stderr: '' }; };
  const row = findElement(root, 'pull-row-s-a/b-7');
  view.suppressClick = true;
  row.handlers.on_click();
  assert.equal(calls.length, 0);
  assert.equal(view.suppressClick, false);
  row.handlers.on_click();
  assert.deepEqual(calls[0], ['open', ['--', 'https://github.com/a/b/pull/7']]);
  let dialog;
  view.openDialog = (kind, args) => { dialog = { kind, args }; };
  row.handlers.right({}, { stop_propagation() {} });
  assert.equal(dialog.kind, 'pull');
  assert.equal(dialog.args.pr.number, 7);
  assert.equal(dialog.args.space.id, 's');
  // A drag that ended on another row leaves suppressClick set; a fresh press here still clicks.
  view.suppressClick = true;
  const header = findElement(root, 'prs-group-s');
  header.handlers.left({});
  header.handlers.on_click();
  assert.deepEqual(state.shared['workstreams.prsCollapsed'], ['space:s']);
  view.suppressClick = true;
  row.handlers.left({});
  row.handlers.on_click();
  assert.equal(calls.length, 2);
  // Going to the space moved from the header's click to the first item of its menu.
  header.handlers.right({}, { stop_propagation() {} });
  assert.equal(dialog.kind, 'space');
  assert.deepEqual(dialog.args.goTo, { label: 'Go to task', id: 's' });
  const [first, second] = WorkstreamDialog.prototype.menuItems.call({ menu: 'space', p: dialog.args });
  assert.equal(first.label, 'Go to task');
  assert.equal(second.label, 'See PRs');
  WorkstreamDialog.prototype.choose.call({ p: dialog.args, close() {} }, first.action);
  assert.deepEqual(state.commands.at(-1), { name: 'space.select', args: { id: 's' } });
  WorkstreamDialog.prototype.choose.call({ p: dialog.args, space: dialog.args.space, project: dialog.args.project, close() {} }, second.action);
  assert.deepEqual(state.shared['workstreams.prsFilter'], { space: 's', reveal: true });
  assert.equal(state.shared['workstreams.tab'], 'prs');
});

test('PRs tab headers fold on their own key and keep their counts', () => {
  const originalNow = Date.now;
  Date.now = () => new Date(2026, 11, 3, 12).getTime();
  try {
    const { state, view, render } = inboxFixture([
      { id: 'p', name: 'P', machine: null, tabs: [] },
      { id: 'c', name: 'P: child', machine: null, tabs: [] },
      { id: 'd', name: 'P: child: deep', machine: null, tabs: [] },
      { id: 't', name: 'Task', machine: null, tabs: [] },
    ]);
    view.notes = [
      { path: '/P.md', file: 'P', type: 'project-index', spaces: [], links: ['https://github.com/a/b/pull/2'] },
      { path: '/child.md', file: 'child', spaces: ['P: child'], links: ['https://github.com/a/b/pull/1', 'https://github.com/a/b/pull/6'] },
      { path: '/deep.md', file: 'deep', spaces: ['P: child: deep'], links: ['https://github.com/a/b/pull/5'] },
      { path: '/Task.md', file: 'Task', spaces: ['Task'], links: ['https://github.com/a/b/pull/3'] },
    ];
    // #6 closed as a draft: it shows ×, and no header counts it as open.
    const prs = [...Array.from({ length: 5 }, (_, index) => searchPull(index + 1)), searchPull(6, { state: 'CLOSED', isDraft: true })];
    view.repos['a/b'] = { at: Date.now(), pulls: searchRecord(prs).pulls.map(entry => entry.pr), threads: { 1: 1, 4: 2 } };
    view.searchPulls.set('first', searchRecord(prs.slice(0, 5), { 1: 1, 4: 2 }));
    state.shared['workstreams.tab'] = 'prs';
    const counts = id => [...[...findElement(render(), id).children].at(-1).children].map(child => child.children[0]);
    const click = id => { const header = findElement(render(), id); header.handlers.left({}); header.handlers.on_click({}, cx); };
    assert.deepEqual(listIds(render()), ['prs-group-p', 'pull-row-p-a/b-2', 'prs-space-c', 'pull-row-c-a/b-1', 'pull-row-c-a/b-6',
      'prs-space-d', 'pull-row-d-a/b-5', 'prs-group-t', 'pull-row-t-a/b-3', 'no-workstream', 'unfiled-repo-a/b', 'pull-row-no-workstream-a/b-4']);
    assert.equal(findElement(render(), 'pull-row-c-a/b-6').children[0].children[0], '×');
    click('prs-group-p');
    assert.deepEqual(state.shared['workstreams.prsCollapsed'], ['space:p']);
    assert.deepEqual(listIds(render()), ['prs-group-p', 'prs-group-t', 'pull-row-t-a/b-3', 'no-workstream', 'unfiled-repo-a/b', 'pull-row-no-workstream-a/b-4']);
    assert.deepEqual(counts('prs-group-p'), ['3', '✍️ 1'], 'a folded project still says what needs you');
    // Projects keeps its own fold state.
    assert.equal(state.shared['workstreams.collapsed'], undefined);
    state.shared['workstreams.tab'] = 'projects';
    state.shared['workstreams.collapsed'] = ['P'];
    state.shared['workstreams.tab'] = 'prs';
    click('prs-group-p');
    assert.deepEqual(state.shared['workstreams.prsCollapsed'], []);
    assert.deepEqual(state.shared['workstreams.collapsed'], ['P']);
    assert.ok(findElement(render(), 'pull-row-c-a/b-1'), 'folding P in Projects leaves the PRs tab open');
    // Folding a workstream folds what's nested under it and counts it too.
    click('prs-space-c');
    const ids = listIds(render());
    assert.ok(ids.includes('prs-space-c') && !ids.includes('pull-row-c-a/b-1') && !ids.includes('prs-space-d'));
    assert.deepEqual(counts('prs-space-c'), ['2', '✍️ 1']);
    click('no-workstream');
    assert.ok(!listIds(render()).includes('pull-row-no-workstream-a/b-4'));
    assert.deepEqual([...findElement(render(), 'no-workstream').children].slice(2).map(child => child.children[0]), ['1', '✍️ 1']);
    assert.ok(!state.shared['workstreams.collapsed'].includes('\u0000unfiled'));
    assert.equal(state.badge, '2');
  } finally { Date.now = originalNow; }
});

test('the PRs tab lists a big stack row by row and shows a project without a main space', t => {
  t.mock.method(Date, 'now', () => new Date(2026, 11, 3, 12).getTime());
  const { state, view, render } = inboxFixture([{ id: 'c', name: 'P: child', machine: null, tabs: [] }]);
  state.shared['workstreams.tab'] = 'prs';
  state.shared['workstreams.prs'] = { 'a/b#8': { project: 'P' } };
  const prs = Array.from({ length: 8 }, (_, index) => searchPull(index + 1));
  view.notes = [{ path: '/P.md', file: 'P', type: 'project-index', spaces: [], links: [] },
    { path: '/child.md', file: 'child', spaces: ['P: child'], links: prs.slice(0, 7).map(pr => pr.url) }];
  view.repos['a/b'] = { at: Date.now(), pulls: searchRecord(prs).pulls.map(entry => entry.pr), threads: {} };
  const root = render();
  assert.deepEqual(listIds(root), ['prs-group-P', 'pull-row-project-P-a/b-8', 'prs-space-c',
    ...[1, 2, 3, 4, 5, 6, 7].map(number => `pull-row-c-a/b-${number}`)]);
  // A project without a main space folds by name, and its menu is the project menu.
  let dialog;
  view.openDialog = (kind, args) => { dialog = { kind, args }; };
  findElement(root, 'prs-group-P').handlers.right({}, { stop_propagation() {} });
  assert.equal(dialog.kind, 'project');
  findElement(root, 'prs-group-P').handlers.on_click({}, cx);
  assert.deepEqual(listIds(render()), ['prs-group-P']);
});

test('the Dock badge counts each PR once, whichever tab is showing', () => {
  const pr = (number, fields) => ({ number, title: `Pull ${number}`, state: 'OPEN', headRefName: `b${number}`, baseRefName: 'main', url: `https://github.com/a/b/pull/${number}`, ...fields });
  const { state, view, render } = pullFixture([pr(1), pr(2, { reviewDecision: 'CHANGES_REQUESTED' }), pr(3)]);
  view.repos['a/b'].threads[1] = 2;
  render();
  assert.equal(state.badge, '2');
  for (const tab of ['prs', 'projects', 'prs']) {
    state.shared['workstreams.tab'] = tab;
    render();
    assert.equal(state.badge, '2', tab);
  }
  const root = render();
  assert.equal(findElement(root, 'pull-row-s-a/b-1').children[3].children[0], 'you');
});

function filterFixture() {
  const { state, view, render } = inboxFixture([
    { id: 'p', name: 'P', machine: null, tabs: [] },
    { id: 'c', name: 'P: child', machine: null, tabs: [] },
    { id: 'd', name: 'P: child: deep', machine: null, tabs: [] },
    { id: 's', name: 'P: sibling', machine: null, tabs: [] },
    { id: 't', name: 'Task', machine: null, tabs: [] },
  ]);
  const prs = Array.from({ length: 6 }, (_, i) => searchPull(i + 1));
  view.notes = [
    { path: '/P.md', file: 'P', type: 'project-index', spaces: [], links: [prs[0].url] },
    { path: '/child.md', file: 'child', spaces: ['P: child'], links: [prs[1].url] },
    { path: '/deep.md', file: 'deep', spaces: ['P: child: deep'], links: [prs[2].url] },
    { path: '/sibling.md', file: 'sibling', spaces: ['P: sibling'], links: [prs[3].url] },
    { path: '/task.md', file: 'task', spaces: ['Task'], links: [prs[4].url] },
  ];
  view.repos['a/b'] = { at: Date.now(), pulls: searchRecord(prs).pulls.map(entry => entry.pr), threads: { 2: 1 } };
  view.searchPulls.set('first', searchRecord(prs, { 2: 1, 6: 1 }));
  return { state, view, render };
}

test('Projects has no PR rows or inbox but counts placed and unfiled PRs needing you', t => {
  t.mock.method(Date, 'now', () => new Date(2026, 11, 3, 12).getTime());
  const { state, render } = filterFixture();
  state.shared['workstreams.tab'] = 'projects';
  const root = render();
  assert.ok(findElement(root, 'space-p'));
  assert.ok(!listIds(root).some(id => id?.startsWith('pull-') || id?.startsWith('pulls-')));
  assert.equal(findElement(root, 'no-workstream'), null);
  assert.equal(state.badge, '2');
});

test('See PRs opens the selected workstream or project from each context menu', () => {
  const { state, view } = fixture([
    { id: 'p', name: 'P', machine: null, tabs: [] },
    { id: 'c', name: 'P: child', machine: null, tabs: [] },
    { id: 'q', name: 'Q: child', machine: null, tabs: [] },
  ]);
  state.shared['workstreams.expanded'] = ['space:p'];
  view.notes = [
    { path: '/P.md', file: 'P', type: 'project-index', spaces: [], links: [] },
    { path: '/Q.md', file: 'Q', type: 'project-index', spaces: [], links: [] },
  ];
  let dialog;
  view.openDialog = (kind, args) => { dialog = { kind, args }; };
  for (const [id, expected] of [
    ['space-c', { space: 'c', reveal: true }],
    ['space-p', { project: 'P', reveal: true }],
    ['project-name-Q', { project: 'Q', reveal: true }],
  ]) {
    state.shared['workstreams.tab'] = 'projects';
    const root = renderFixture(view, state);
    const row = findElement(root, id);
    assert.ok(row, `missing menu target ${id}`);
    row.handlers.right({}, { stop_propagation() {} });
    const { kind, args } = dialog;
    const items = WorkstreamDialog.prototype.menuItems.call({ menu: kind, p: args, project: args.project });
    assert.equal(items[0].label, 'See PRs');
    let closed = false;
    WorkstreamDialog.prototype.choose.call({ p: args, space: args.space, project: args.project, close() { closed = true; } }, items[0].action);
    assert.deepEqual(state.shared['workstreams.prsFilter'], expected);
    assert.equal(state.shared['workstreams.tab'], 'prs');
    assert.equal(closed, true);
  }
});

test('a space filter includes descendants, hides the inbox, and can be cleared', t => {
  t.mock.method(Date, 'now', () => new Date(2026, 11, 3, 12).getTime());
  const { state, render } = filterFixture();
  state.shared['workstreams.prsFilter'] = { space: 'c' };
  let root = render();
  assert.equal(findElement(root, 'prs-filter').children[0].children[0], 'PRs for P: child');
  assert.ok(findElement(root, 'pull-row-c-a/b-2'));
  assert.ok(findElement(root, 'pull-row-d-a/b-3'));
  for (const id of ['pull-row-p-a/b-1', 'pull-row-s-a/b-4', 'pull-row-t-a/b-5', 'no-workstream']) assert.equal(findElement(root, id), null);
  assert.equal(state.badge, '2', 'filtering does not hide attention');
  findElement(root, 'prs-filter-clear').handlers.on_click({}, cx);
  assert.equal(state.shared['workstreams.prsFilter'], null);
  root = render();
  assert.equal(findElement(root, 'prs-filter'), null);
  for (const id of ['pull-row-p-a/b-1', 'pull-row-s-a/b-4', 'pull-row-t-a/b-5', 'no-workstream']) assert.ok(findElement(root, id));
});

test('a project filter shows its project and workstreams but not other PRs', t => {
  t.mock.method(Date, 'now', () => new Date(2026, 11, 3, 12).getTime());
  const { state, render } = filterFixture();
  state.shared['workstreams.prsFilter'] = { project: 'P' };
  const root = render();
  assert.equal(findElement(root, 'prs-filter').children[0].children[0], 'PRs for P');
  for (const id of ['pull-row-p-a/b-1', 'pull-row-c-a/b-2', 'pull-row-d-a/b-3', 'pull-row-s-a/b-4']) assert.ok(findElement(root, id));
  assert.equal(findElement(root, 'pull-row-t-a/b-5'), null);
  assert.equal(findElement(root, 'no-workstream'), null);
});

test('See PRs unfolds what it opens once, then folding works again', t => {
  t.mock.method(Date, 'now', () => new Date(2026, 11, 3, 12).getTime());
  const { state, render } = filterFixture();
  state.shared['workstreams.prsCollapsed'] = ['space:p', 'space:c', 'space:t'];
  state.shared['workstreams.prsFilter'] = { space: 'c', reveal: true };
  let root = render();
  assert.ok(findElement(root, 'pull-row-c-a/b-2'), 'the folded target opens');
  assert.deepEqual(state.shared['workstreams.prsCollapsed'], ['space:t'], 'other folds stay');
  assert.deepEqual(state.shared['workstreams.prsFilter'], { space: 'c' });
  findElement(render(), 'prs-space-c').handlers.on_click({}, cx);
  assert.equal(findElement(render(), 'pull-row-c-a/b-2'), null);
});

test('a project filter naming a project that is gone is ignored', t => {
  t.mock.method(Date, 'now', () => new Date(2026, 11, 3, 12).getTime());
  const { state, render } = filterFixture();
  state.shared['workstreams.prsFilter'] = { project: 'Renamed away' };
  const root = render();
  assert.equal(findElement(root, 'prs-filter'), null);
  assert.ok(findElement(root, 'no-workstream'));
});

test('clicking PRs clears a filter whether the tab is selected or not', t => {
  t.mock.method(Date, 'now', () => new Date(2026, 11, 3, 12).getTime());
  const { state, render } = filterFixture();
  for (const tab of ['prs', 'projects']) {
    state.shared['workstreams.tab'] = tab;
    state.shared['workstreams.prsFilter'] = { space: 'c' };
    findElement(render(), 'tab-prs').handlers.on_click({}, cx);
    assert.equal(state.shared['workstreams.prsFilter'], null);
    assert.equal(state.shared['workstreams.tab'], 'prs');
    assert.ok(findElement(render(), 'no-workstream'));
  }
});

test('a filter for a removed space is ignored', t => {
  t.mock.method(Date, 'now', () => new Date(2026, 11, 3, 12).getTime());
  const { state, render } = filterFixture();
  state.shared['workstreams.prsFilter'] = { space: 'gone' };
  const root = render();
  assert.equal(findElement(root, 'prs-filter'), null);
  for (const id of ['pull-row-p-a/b-1', 'pull-row-c-a/b-2', 'pull-row-d-a/b-3', 'pull-row-s-a/b-4', 'pull-row-t-a/b-5', 'no-workstream']) assert.ok(findElement(root, id));
});

test('focusing an ask checks it, excludes it from the badge, and a new turn restores needs you', () => {
  const { state, view } = fixture([{ id: 'a', name: 'P: alpha', machine: null, tabs: [{ id: 'tab' }] }]);
  state.machines = [{ name: null, layout: 'ready' }];
  state.agents = [{ address: 't', space: 'a', pane: 'pane', tab: 'tab', status: 'done', since: 10, title: 'agent' }];
  state.terminals = [{ address: 't', labels: { 'workstreams.glance': '❓ Proceed?' } }];
  renderFixture(view, state);
  assert.equal(state.badge, '1');
  state.focus = { terminal: 't', pane: 'pane' };
  let root = renderFixture(view, state);
  assert.equal(state.badge, '');
  assert.match(textContent(findElement(root, 'space-a')), /● checked/);
  assert.equal(JSON.parse(view.snapshot).workstreams[0].agents[0].status, 'checked');
  assert.equal(state.shared['workstreams.acks'].t.kind, 'checked');
  renderFixture(view, state);
  assert.equal(JSON.parse(view.snapshot).workstreams[0].status, 'checked');
  state.agents[0].since = 11;
  root = renderFixture(view, state);
  assert.equal(state.badge, '1');
  assert.match(textContent(findElement(root, 'space-a')), /● needs you/);
  assert.equal(state.shared['workstreams.acks'].t, undefined);
  state.focus = null;
  renderFixture(view, state);
  state.focus = { terminal: 't', pane: 'pane' };
  renderFixture(view, state);
  assert.equal(JSON.parse(view.snapshot).workstreams[0].status, 'checked');
  state.terminals[0].labels['workstreams.glance'] = '❓ A different question?';
  renderFixture(view, state);
  assert.equal(JSON.parse(view.snapshot).workstreams[0].status, 'blocked');
});

test('Copy Herdr link on an agent row copies a Markdown agent link; a shell row has none', () => {
  const { state, view } = fixture([{ id: 'a', name: 'P: alpha', machine: null, tabs: [{ id: 'tab' }] }]);
  state.agents = [{ address: 't19', space: 'a', pane: 'pane', tab: 'tab', status: 'working', title: 'HERDR: Fix [cart]' }];
  state.terminals = [{ address: 't19', labels: {} }];
  state.shared['workstreams.expanded'] = ['space:a'];
  findElement(renderFixture(view, state), 'agent-t19').handlers.right({}, { stop_propagation() {} });
  const props = state.overlays.at(-1).props;
  assert.ok(WorkstreamDialog.prototype.menuItems.call({ menu: 'terminal', p: props }).some(item => item.action === 'copy-link'));
  let copied;
  const dialog = { p: props, close() { this.closed = true; } };
  WorkstreamDialog.prototype.choose.call(dialog, 'copy-link', { write_to_clipboard(text) { copied = text; } });
  assert.equal(copied, '[Fix \\[cart\\] (t19)](herdr://agent/t19)');
  assert.equal(dialog.closed, true);
  view.terminalControls(div(), 'ws/t2', 'zsh').handlers.right({}, { stop_propagation() {} });
  assert.equal(WorkstreamDialog.prototype.menuItems.call({ menu: 'terminal', p: state.overlays.at(-1).props }).some(item => item.action === 'copy-link'), false);
});

test('Mark done on an agent clears its current ask and not its next turn', () => {
  const { state, view } = fixture([{ id: 'a', name: 'P: alpha', machine: null, tabs: [{ id: 'tab' }] }]);
  state.agents = [{ address: 't', space: 'a', pane: 'pane', tab: 'tab', status: 'blocked', since: 10, title: 'agent' }];
  state.terminals = [{ address: 't', labels: { 'workstreams.glance': '❓ Proceed?' } }];
  state.shared['workstreams.expanded'] = ['space:a'];
  const root = renderFixture(view, state), row = findElement(root, 'agent-t');
  assert.ok(row.id);
  row.handlers.right({}, { stop_propagation() {} });
  const props = state.overlays.at(-1).props;
  assert.deepEqual(props.doneTargets, ['t']);
  const dialog = { p: props, close() { this.closed = true; } };
  assert.ok(WorkstreamDialog.prototype.menuItems.call({ menu: 'terminal', p: props }).some(item => item.action === 'mark-done'));
  WorkstreamDialog.prototype.choose.call(dialog, 'mark-done', {});
  assert.equal(dialog.closed, true);
  renderFixture(view, state);
  assert.equal(JSON.parse(view.snapshot).workstreams[0].agents[0].status, 'idle');
  assert.equal(state.badge, '');
  state.agents[0].since = 11;
  renderFixture(view, state);
  assert.equal(JSON.parse(view.snapshot).workstreams[0].agents[0].status, 'blocked');
  assert.equal(state.badge, '1');
});

test('Mark done on a workstream covers nested agents but not siblings or working agents', () => {
  const spaces = ['P', 'P: parent', 'P: parent: child', 'P: parent: child: grandchild', 'P: other'].map((name, i) => ({ id: String(i), name, machine: null, tabs: [{ id: `tab${i}` }] }));
  const { state, view } = fixture(spaces);
  state.agents = [
    { address: 'parent', space: '1', status: 'done', since: 1 },
    { address: 'child', space: '2', status: 'blocked', since: 2 },
    { address: 'working', space: '3', status: 'working', since: 3 },
    { address: 'other', space: '4', status: 'blocked', since: 4 },
  ];
  state.terminals = state.agents.map(agent => ({ address: agent.address, labels: {} }));
  const root = renderFixture(view, state), parent = findElement(root, 'space-1');
  parent.handlers.right({}, { stop_propagation() {} });
  const props = state.overlays.at(-1).props;
  assert.deepEqual(props.doneTargets, ['parent', 'child']);
  WorkstreamDialog.prototype.choose.call({ p: props, close() {} }, 'mark-done', {});
  renderFixture(view, state);
  const agents = JSON.parse(view.snapshot).workstreams.flatMap(item => item.agents);
  assert.deepEqual(Object.fromEntries(agents.map(agent => [agent.address, agent.status])), { parent: 'idle', child: 'idle', working: 'working', other: 'blocked' });
  state.agents[1].since++;
  renderFixture(view, state);
  assert.equal(JSON.parse(view.snapshot).workstreams.flatMap(item => item.agents).find(agent => agent.address === 'child').status, 'blocked');
});

test('unfolded nested folders and project headers roll up in urgency order', () => {
  const spaces = [
    { id: 'folder', name: 'P: folder', machine: null, tabs: [] },
    { id: 'a', name: 'P: folder: inner: a', machine: null, tabs: [{ id: 'ta' }] },
    { id: 'b', name: 'P: folder: inner: b', machine: null, tabs: [{ id: 'tb' }] },
    { id: 'c', name: 'P: folder: c', machine: null, tabs: [{ id: 'tc' }] },
  ];
  const { state, view } = fixture(spaces);
  state.agents = [
    { address: 'a', space: 'a', status: 'done', since: 1 },
    { address: 'b', space: 'b', status: 'done', since: 2 },
    { address: 'c', space: 'c', status: 'working', since: 3 },
  ];
  state.terminals = [{ address: 'a', labels: { 'workstreams.glance': '❓ First?' } }, { address: 'b', labels: {} }, { address: 'c', labels: {} }];
  state.shared['workstreams.acks'] = { a: { kind: 'checked', token: ackToken(state.agents[0], state.terminals[0]) } };
  let root = renderFixture(view, state);
  const inner = `space-${derivedKey('P', 'P: folder: inner')}`;
  assert.match(textContent(findElement(root, 'space-folder')), /● checked/);
  assert.match(textContent(findElement(root, inner)), /● checked/);
  assert.match(textContent(findElement(root, 'project-name-P')), /● checked/);
  state.terminals[1].labels['workstreams.glance'] = '❓ Second?';
  root = renderFixture(view, state);
  assert.match(textContent(findElement(root, 'space-folder')), /● needs you/);
  assert.match(textContent(findElement(root, inner)), /● needs you/);
  state.terminals[1].labels['workstreams.glance'] = '';
  state.shared['workstreams.acks'] = {};
  state.terminals[0].labels['workstreams.glance'] = '';
  root = renderFixture(view, state);
  assert.match(textContent(findElement(root, inner)), /● done/);
});

test('acknowledgements for vanished terminals are pruned without losing offline ones', () => {
  const { state, view } = fixture([{ id: 'p', name: 'P', machine: null, tabs: [] }]);
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'unavailable' }];
  state.shared['workstreams.acks'] = { gone: { kind: 'done', token: 'x' }, 'ws/t': { kind: 'checked', token: 'y' } };
  renderFixture(view, state);
  assert.equal(state.shared['workstreams.acks'].gone, undefined);
  assert.ok(state.shared['workstreams.acks']['ws/t']);
});

test('Mark done on a project header covers every workstream and hides itself afterwards', () => {
  const spaces = ['P: one', 'P: folder: two', 'Q: other'].map((name, i) => ({ id: String(i), name, machine: null, tabs: [{ id: `tab${i}` }] }));
  const { state, view } = fixture(spaces);
  state.agents = [
    { address: 'one', space: '0', status: 'done', since: 1 },
    { address: 'two', space: '1', status: 'blocked', since: 2 },
    { address: 'other', space: '2', status: 'done', since: 3 },
  ];
  state.terminals = state.agents.map(agent => ({ address: agent.address, labels: {} }));
  let root = renderFixture(view, state), header = findElement(root, 'project-name-P');
  assert.ok(header.id);
  header.handlers.right({}, { stop_propagation() {} });
  let props = state.overlays.at(-1).props;
  assert.deepEqual(props.doneTargets, ['one', 'two']);
  WorkstreamDialog.prototype.choose.call({ p: props, close() {} }, 'mark-done', {});
  root = renderFixture(view, state);
  assert.match(textContent(findElement(root, 'project-name-P')), /● idle/);
  findElement(root, 'project-name-P').handlers.right({}, { stop_propagation() {} });
  props = state.overlays.at(-1).props;
  assert.deepEqual(props.doneTargets, []);
  assert.equal(WorkstreamDialog.prototype.menuItems.call({ menu: 'project', p: props, project: props.project }).some(item => item.action === 'mark-done'), false);
  assert.equal(JSON.parse(view.snapshot).workstreams.find(item => item.name === 'Q: other').agents[0].status, 'done');
});

test('a project main with tabs shows the rollup even while unfolded', () => {
  const { state, view } = fixture([{ id: 'p', name: 'P', machine: null, tabs: [{ id: 'p-tab' }] }, { id: 'c', name: 'P: child', machine: null, tabs: [{ id: 'c-tab' }] }]);
  state.agents = [{ address: 'p', space: 'p', status: 'working' }, { address: 'c', space: 'c', status: 'blocked' }];
  const root = renderFixture(view, state);
  assert.match(textContent(findElement(root, 'space-p')), /● needs you/);
  assert.equal(JSON.parse(view.snapshot).workstreams.find(item => item.space === 'p').status, 'blocked');
});

test('persisted checked survives a sidebar restart and unfocused windows do not acknowledge', () => {
  const { state, view } = fixture([{ id: 'a', name: 'P: alpha', machine: null, tabs: [{ id: 'tab' }] }]);
  state.agents = [{ address: 't', space: 'a', pane: 'pane', tab: 'tab', status: 'blocked', since: 10 }];
  state.terminals = [{ address: 't', labels: { 'workstreams.glance': '❓ Proceed?' } }];
  state.focus = { terminal: 't', pane: 'pane' };
  state.window = { active: false };
  renderFixture(view, state);
  assert.equal(state.shared['workstreams.acks'], undefined);
  state.window.active = true;
  renderFixture(view, state);
  assert.equal(state.shared['workstreams.acks'].t.kind, 'checked');
  state.focus = null;
  view.lastFocusedTerminal = undefined;
  renderFixture(view, state);
  assert.equal(JSON.parse(view.snapshot).workstreams[0].status, 'checked');
});

test('the PRs project header offers Mark done for its workstreams', () => {
  const { state, view } = fixture([{ id: 'a', name: 'P: one', machine: null, tabs: [{ id: 'tab' }] }]);
  state.agents = [{ address: 't', space: 'a', status: 'blocked', since: 1 }];
  state.terminals = [{ address: 't', labels: {} }];
  renderFixture(view, state);
  const group = groupSpaces(state.spaces, [{ file: 'P', type: 'project-index', spaces: [], links: [] }])[0], project = { name: group.name, note: null };
  const row = view.prsGroupRow(group, 'P', null, project, false, { open: 0, you: 0 }, theme);
  row.handlers.right({}, { stop_propagation() {} });
  assert.deepEqual(state.overlays.at(-1).props.doneTargets, ['t']);
});

test('focus acknowledges the shown terminal, never the pane it replaces', () => {
  const { state, view } = fixture([{ id: 'a', name: 'P: alpha', machine: null, tabs: [{ id: 'tab' }] }]);
  state.agents = ['under', 'shown'].map(address => ({ address, space: 'a', pane: 'pane', status: 'blocked', since: 1 }));
  state.terminals = state.agents.map(agent => ({ address: agent.address, state: 'live', labels: {} }));
  state.focus = { pane: 'pane', terminal: 'under', shown: 'shown' };
  renderFixture(view, state);
  assert.equal(state.shared['workstreams.acks'].shown.kind, 'checked');
  assert.equal(state.shared['workstreams.acks'].under, undefined);
});

test('hidden or missing windows never acknowledge the focused ask', () => {
  for (const win of [null, { active: false, visible: true }, { active: true, visible: false }]) {
    const { state, view } = fixture([{ id: 'a', name: 'P: alpha', machine: null, tabs: [] }]);
    state.agents = [{ address: 't', space: 'a', status: 'blocked', since: 1 }];
    state.terminals = [{ address: 't', state: 'live', labels: { 'workstreams.glance': '❓ Proceed?' } }];
    state.window = win; state.focus = { pane: 'pane', terminal: 't' };
    renderFixture(view, state);
    assert.equal(state.shared['workstreams.acks'], undefined);
    assert.equal(state.badge, '1');
  }
});

test('acks prune exited agents and ended terminals while preserving offline ones', () => {
  const { state, view } = fixture([{ id: 'p', name: 'P', machine: null, tabs: [] }]);
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'unavailable' }];
  state.agents = [{ address: 'dead', space: 'p', status: 'blocked', since: 1 }, { address: 'bad', space: 'p', status: 'done', since: 1 }];
  state.terminals = [{ address: 'shell', state: 'live' }, { address: 'dead', state: 'exited' }, { address: 'ws/dead', state: 'exited' }, { address: 'ws/offline', state: 'live' }, { address: 'bad', state: 'live' }];
  state.focus = { pane: 'pane', terminal: 'dead' };
  state.shared['workstreams.acks'] = { shell: { kind: 'done', token: 'x' }, dead: { kind: 'done', token: ackToken(state.agents[0], state.terminals[1]) }, 'ws/dead': { kind: 'done', token: 'x' }, 'ws/offline': { kind: 'done', token: 'x' }, bad: null };
  renderFixture(view, state);
  assert.deepEqual(state.shared['workstreams.acks'], { 'ws/offline': { kind: 'done', token: 'x' } });
});

test('checked and marked-done urgent asks do not toast again on sidebar restart', () => {
  for (const kind of ['checked', 'done']) {
    const { state, view } = fixture([{ id: 'a', name: 'P: alpha', machine: null, tabs: [] }]);
    const agent = { address: 't', space: 'a', status: 'idle', since: 1 }, terminal = { address: 't', state: 'live', labels: { 'workstreams.glance': '🚨 Critical' } };
    state.agents = [agent]; state.terminals = [terminal];
    state.shared['workstreams.acks'] = { t: { kind, token: ackToken(agent, terminal) } };
    renderFixture(view, state);
    assert.equal(state.notifications.length, 0);
    terminal.labels['workstreams.glance'] = '🚨 New critical ask';
    renderFixture(view, state);
    assert.equal(state.notifications.length, 1);
  }
});

// Archive or unarchive from a row's menu, answering yes when Archive asks first.
function toggleArchive(state, props = state.overlays.at(-1).props) {
  const handle = { focus_handle: () => ({ focus() {} }) }, before = state.overlays.length;
  new WorkstreamDialog({ ...props, overlay: 'overlay' }, handle).choose('archive', cx);
  if (state.overlays.length > before) new WorkstreamDialog({ ...state.overlays.at(-1).props, overlay: 'overlay' }, handle).submit(cx);
}

function statusFilterFixture() {
  const spaces = [
    { id: 'parent', name: 'P: folder', machine: null, tabs: [{ id: 'tp' }] },
    { id: 'child', name: 'P: folder: child', machine: null, tabs: [{ id: 'tc' }] },
    { id: 'sibling', name: 'P: sibling', machine: null, tabs: [{ id: 'ts' }] },
    { id: 'q', name: 'Q', machine: null, tabs: [{ id: 'tq' }] },
    { id: 'other', name: 'Q: other', machine: null, tabs: [{ id: 'to' }] },
    { id: 'task', name: 'Task', machine: null, tabs: [{ id: 'tt' }] },
    { id: 'ws/remote', name: 'P: remote', machine: 'ws', tabs: [{ id: 'tr' }] },
  ];
  const { state, view } = fixture(spaces);
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  state.agents = [
    { address: 'working', space: 'parent', tab: 'tp', pane: 'pp', status: 'working' },
    { address: 'blocked', space: 'child', tab: 'tc', pane: 'pc', status: 'blocked' },
    { address: 'idle', space: 'child', tab: 'tc', pane: 'pi', status: 'idle' },
    { address: 'done', space: 'sibling', tab: 'ts', pane: 'pd', status: 'done' },
    { address: 'checked', space: 'q', tab: 'tq', pane: 'pq', status: 'blocked', since: 1 },
    { address: 'other-idle', space: 'other', tab: 'to', pane: 'po', status: 'idle' },
    { address: 'urgent', space: 'task', tab: 'tt', pane: 'pt', status: 'done' },
    { address: 'ws/offline', space: 'ws/remote', tab: 'tr', pane: 'pr', status: 'blocked' },
  ];
  state.terminals = state.agents.map(agent => ({ address: agent.address, labels: agent.address === 'urgent' ? { 'workstreams.glance': '🚨 urgent: help' } : {} }));
  state.terminals.push({ address: 'shell', labels: {} });
  state.panes = [{ terminal: 'shell', tab: 'tc', pane: 'ps', name: 'shell' }];
  state.shared['workstreams.acks'] = { checked: { kind: 'checked', token: ackToken(state.agents[4], state.terminals[4]) } };
  renderFixture(view, state);
  state.spaces = spaces.filter(space => space.id !== 'ws/remote');
  state.machines[1].layout = 'unavailable';
  return { state, view, render: width => renderFixture(view, state, width) };
}

function orchestratorFilterFixture() {
  const result = statusFilterFixture();
  for (const terminal of result.state.terminals) {
    if (terminal.address === 'blocked' || terminal.address === 'other-idle') terminal.labels['workstreams.role'] = 'orchestrator';
  }
  return result;
}

test('orchestrator chip counts two labelled terminals and shows their spaces and ancestors', () => {
  const { state, render } = orchestratorFilterFixture();
  let root = render();
  assert.equal(textContent(findElement(root, 'orchestrator-filter')), '🎻 2');
  findElement(root, 'orchestrator-filter').handlers.on_click({}, cx);
  root = render();
  assert.equal(state.shared['workstreams.orchestratorFilter'], true);
  assert.deepEqual(findElement(root, 'orchestrator-filter').styles.bg, ['selected']);
  for (const id of ['project-name-P', 'space-parent', 'space-child', 'space-q', 'space-other']) assert.ok(findElement(root, id), id);
  for (const id of ['space-sibling', 'space-task']) assert.equal(findElement(root, id), null, id);
  assert.deepEqual(findElement(root, 'space-parent').styles.opacity, [0.5]);
  assert.deepEqual(findElement(root, 'space-q').styles.opacity, [0.5]);
  assert.equal(findElement(root, 'agent-working'), null);
  assert.equal(findElement(root, 'agent-checked'), null);
  findElement(root, 'orchestrator-filter').handlers.on_click({}, cx);
  assert.equal(state.shared['workstreams.orchestratorFilter'], false);
  assert.ok(findElement(render(), 'space-sibling'));
});

test('no orchestrators leaves a dim zero chip and an empty, clearable filter', () => {
  const { state, render } = statusFilterFixture();
  let root = render(), chip = findElement(root, 'orchestrator-filter');
  assert.equal(textContent(chip), '🎻 0');
  assert.deepEqual(chip.styles.text_color, ['dim']);
  chip.handlers.on_click({}, cx);
  root = render();
  assert.ok(findElement(root, 'status-empty'));
  assert.equal(findElement(root, 'space-parent'), null);
  findElement(root, 'status-show-all').handlers.on_click({}, cx);
  assert.equal(state.shared['workstreams.orchestratorFilter'], false);
  assert.ok(findElement(render(), 'space-parent'));
});

test('orchestrator and Needs you filters require the labelled agent to need you', () => {
  const { state, render } = orchestratorFilterFixture();
  // A different agent in the second orchestrator's space needs you.
  state.agents.push({ address: 'other-blocked', space: 'other', tab: 'to', pane: 'pob', status: 'blocked' });
  state.terminals.push({ address: 'other-blocked', state: 'live', labels: {} });
  let root = render();
  findElement(root, 'orchestrator-filter').handlers.on_click({}, cx);
  findElement(root, 'status-filter-blocked').handlers.on_click({}, cx);
  root = render();
  assert.ok(findElement(root, 'space-child'));
  assert.ok(findElement(root, 'agent-blocked'));
  assert.equal(findElement(root, 'space-other'), null);
  assert.equal(findElement(root, 'space-task'), null);
  state.terminals.find(terminal => terminal.address === 'blocked').labels = {};
  state.terminals.find(terminal => terminal.address === 'idle').labels = { 'workstreams.role': 'orchestrator' };
  root = render();
  assert.ok(findElement(root, 'status-empty'), 'a different blocked agent in the same space does not match');
});

test('orchestrator selection persists across a sidebar reload', () => {
  const { state, render } = orchestratorFilterFixture();
  findElement(render(), 'orchestrator-filter').handlers.on_click({}, cx);
  const restarted = fixture(state.spaces);
  restarted.state.shared = JSON.parse(JSON.stringify(state.shared));
  restarted.state.agents = state.agents;
  restarted.state.terminals = state.terminals;
  restarted.state.panes = state.panes;
  restarted.state.machines = state.machines;
  const root = renderFixture(restarted.view, restarted.state);
  assert.deepEqual(findElement(root, 'orchestrator-filter').styles.bg, ['selected']);
  assert.ok(findElement(root, 'space-child'));
  assert.ok(findElement(root, 'space-other'));
  assert.equal(findElement(root, 'space-sibling'), null);
});

test('a violin in a shell tab name without the label does not count or match', () => {
  const { state, render } = statusFilterFixture();
  state.terminals.find(terminal => terminal.address === 'shell').name = '🎻 scratch';
  state.panes.find(pane => pane.terminal === 'shell').name = '🎻 scratch';
  let root = render();
  assert.equal(textContent(findElement(root, 'orchestrator-filter')), '🎻 0');
  findElement(root, 'orchestrator-filter').handlers.on_click({}, cx);
  root = render();
  assert.equal(findElement(root, 'space-child'), null);
  assert.ok(findElement(root, 'status-empty'));
});

test('orchestrator count includes labelled shells but excludes exited, archived and offline terminals', () => {
  const { state, render } = orchestratorFilterFixture();
  state.terminals.find(terminal => terminal.address === 'shell').labels['workstreams.role'] = 'orchestrator';
  state.terminals.find(terminal => terminal.address === 'other-idle').state = 'exited';
  state.terminals.find(terminal => terminal.address === 'ws/offline').labels['workstreams.role'] = 'orchestrator';
  state.shared['workstreams.archived'] = { 'space:child': true };
  let root = render();
  assert.equal(textContent(findElement(root, 'orchestrator-filter')), '🎻 0');
  state.shared['workstreams.archived'] = {};
  root = render();
  assert.equal(textContent(findElement(root, 'orchestrator-filter')), '🎻 2');
  state.terminals.find(terminal => terminal.address === 'blocked').labels = {};
  state.shared['workstreams.expanded'] = ['space:child'];
  root = render();
  assert.equal(textContent(findElement(root, 'orchestrator-filter')), '🎻 1');
  findElement(root, 'orchestrator-filter').handlers.on_click({}, cx);
  root = render();
  assert.ok(findElement(root, 'space-child'));
  assert.ok(findElement(root, 'terminal-shell'));
  assert.equal(findElement(root, 'space-other'), null);
});

test('orchestrator filter reveals matches under a folded folder without changing the fold', () => {
  for (const statuses of [[], ['blocked']]) {
    const { state, view, render } = orchestratorFilterFixture();
    state.shared['workstreams.orchestratorFilter'] = true;
    state.shared['workstreams.statusFilter'] = statuses;
    state.shared['workstreams.collapsed'] = ['space:parent'];
    for (const width of [300, 100]) {
      const root = render(width);
      assert.ok(findElement(root, 'space-parent'));
      assert.ok(findElement(root, 'space-child'));
      assert.equal(findElement(root, 'space-sibling'), null);
      assert.deepEqual(findElement(root, 'space-parent').styles.opacity, [0.5]);
      state.focus = { space: 'parent' };
      view.stepSpace(1);
      assert.deepEqual(state.commands.at(-1), { name: 'space.select', args: { id: 'child' } });
    }
    assert.deepEqual(state.shared['workstreams.collapsed'], ['space:parent']);
  }
});

test('orchestrator filter reveals matches under a folded project without dimming its header', () => {
  for (const statuses of [[], ['blocked']]) {
    const { state, render } = orchestratorFilterFixture();
    state.shared['workstreams.orchestratorFilter'] = true;
    state.shared['workstreams.statusFilter'] = statuses;
    state.shared['workstreams.collapsed'] = ['P'];
    const root = render();
    assert.ok(findElement(root, 'project-name-P'));
    assert.equal(findElement(root, 'project-name-P').styles.opacity, undefined);
    assert.ok(findElement(root, 'space-parent'));
    assert.ok(findElement(root, 'space-child'));
    assert.equal(findElement(root, 'space-sibling'), null);
    assert.deepEqual(state.shared['workstreams.collapsed'], ['P']);
  }
});

test('a labelled sub-agent does not count as an orchestrator or match its space', () => {
  const { state, render } = statusFilterFixture();
  state.agents.push({ address: 'sub-agent', space: 'child', tab: 'tc', pane: 'sub-pane', status: 'blocked' });
  state.terminals.push({ address: 'sub-agent', parent: 'blocked', state: 'live', labels: { 'workstreams.role': 'orchestrator' } });
  let root = render();
  assert.equal(textContent(findElement(root, 'orchestrator-filter')), '🎻 0');
  findElement(root, 'orchestrator-filter').handlers.on_click({}, cx);
  root = render();
  assert.equal(findElement(root, 'space-child'), null);
  assert.ok(findElement(root, 'status-empty'));
});

test('orchestrator filter works on the rail without affecting the PRs tab', () => {
  const { state, render } = orchestratorFilterFixture();
  state.shared['workstreams.orchestratorFilter'] = true;
  let root = render(100);
  assert.equal(findElement(root, 'orchestrator-filter'), null);
  assert.ok(findElement(root, 'space-child'));
  assert.equal(findElement(root, 'space-sibling'), null);
  state.shared['workstreams.tab'] = 'prs';
  root = render();
  const filtered = listIds(root);
  state.shared['workstreams.orchestratorFilter'] = false;
  assert.deepEqual(listIds(render()), filtered);
});

test('orchestrator, machine and search filters intersect and retain folded ancestors', () => {
  const { state, view, render } = machineFixture();
  state.terminals.find(terminal => terminal.address === 'ws/blocked').labels = { 'workstreams.role': 'orchestrator' };
  state.terminals.find(terminal => terminal.address === 'ws2/done').labels = { 'workstreams.role': 'orchestrator' };
  state.shared['workstreams.orchestratorFilter'] = true;
  state.shared['workstreams.machineFilter'] = ['ws'];
  state.shared['workstreams.collapsed'] = ['space:lead'];
  view.searchInput = searchState('remote');
  let root = render();
  assert.equal(textContent(findElement(root, 'orchestrator-filter')), '🎻 2');
  assert.ok(findElement(root, 'space-ws/child'));
  assert.deepEqual(findElement(root, 'space-lead').styles.opacity, [0.5]);
  assert.equal(findElement(root, 'space-ws2/other'), null);
  view.searchInput.set_value('other');
  root = render();
  assert.ok(findElement(root, 'status-empty'));
  findElement(root, 'status-show-all').handlers.on_click({}, cx);
  assert.equal(state.shared['workstreams.orchestratorFilter'], false);
  assert.deepEqual(state.shared['workstreams.machineFilter'], []);
  assert.equal(view.searchInput.value(), '');
});

test('status chips count online orchestrators, toggle together, and survive a restart', () => {
  const { state, view, render } = statusFilterFixture();
  let root = render();
  for (const [key, text] of Object.entries({ all: 'All 7', blocked: 'Needs you 2', checked: 'Checked 1', done: 'Done 1', working: 'Working 1', idle: 'Idle 2' })) {
    const chip = findElement(root, `status-filter-${key}`);
    assert.equal(textContent(chip), text);
    assert.equal(chip.id, `status-filter-${key}`);
  }
  findElement(root, 'status-filter-blocked').handlers.on_click({}, cx);
  root = render();
  assert.deepEqual(state.shared['workstreams.statusFilter'], ['blocked']);
  assert.deepEqual(findElement(root, 'status-filter-blocked').styles.bg, ['selected']);
  assert.ok(findElement(root, 'space-child'));
  assert.ok(findElement(root, 'space-task'));
  assert.equal(findElement(root, 'space-sibling'), null);
  assert.equal(findElement(root, 'space-q'), null);
  assert.deepEqual(findElement(root, 'space-parent').styles.opacity, [0.5]);
  assert.deepEqual(findElement(root, 'project-name-P').styles.opacity, [0.5]);
  assert.equal(findElement(root, 'agent-idle'), null);
  assert.equal(findElement(root, 'terminal-shell'), null);
  assert.equal(textContent(findElement(root, 'status-more-child')), '2 more');
  const offline = JSON.parse(view.snapshot).workstreams.find(item => item.name === 'P: remote');
  assert.equal(offline.offline, true);
  assert.equal(findElement(root, `space-${workstreamKey({ space: null, group: 'P', name: 'P: remote', machine: 'ws' })}`), null);
  findElement(root, 'status-filter-done').handlers.on_click({}, cx);
  root = render();
  assert.ok(findElement(root, 'space-sibling'));
  assert.deepEqual(JSON.parse(view.snapshot).statusFilter, ['blocked', 'done']);
  assert.equal(JSON.parse(view.snapshot).workstreams.length, 7, 'snapshot keeps unfiltered workstreams');
  const saved = JSON.parse(JSON.stringify(state.shared));
  const restarted = fixture(state.spaces);
  restarted.state.shared = saved;
  restarted.state.agents = state.agents;
  restarted.state.terminals = state.terminals;
  restarted.state.panes = state.panes;
  restarted.state.machines = state.machines;
  root = renderFixture(restarted.view, restarted.state);
  assert.deepEqual(JSON.parse(restarted.view.snapshot).statusFilter, ['blocked', 'done']);
  assert.ok(findElement(root, 'space-child'));
  assert.ok(findElement(root, 'space-sibling'));
  findElement(root, 'status-filter-all').handlers.on_click({}, cx);
  root = renderFixture(restarted.view, restarted.state);
  assert.deepEqual(restarted.state.shared['workstreams.statusFilter'], []);
  assert.deepEqual(findElement(root, 'status-filter-all').styles.bg, ['selected']);
  assert.ok(findElement(root, 'space-q'));
});

test('more reveals only that workstream and changing filters resets the reveal', () => {
  const { state, render } = statusFilterFixture();
  state.shared['workstreams.statusFilter'] = ['blocked'];
  let root = render();
  assert.ok(findElement(root, 'agent-blocked'));
  findElement(root, 'status-more-child').handlers.on_click({}, cx);
  root = render();
  assert.ok(findElement(root, 'agent-idle'));
  assert.ok(findElement(root, 'terminal-shell'));
  assert.equal(findElement(root, 'status-more-child'), null);
  assert.deepEqual(state.shared['workstreams.statusFilter'], ['blocked']);
  assert.equal(findElement(root, 'space-q'), null);
  findElement(root, 'status-filter-done').handlers.on_click({}, cx);
  root = render();
  assert.equal(findElement(root, 'agent-idle'), null);
  assert.ok(findElement(root, 'status-more-child'));
});

test('a folded folder matches its rollup; the rail applies the filter without chips', () => {
  const { state, render } = statusFilterFixture();
  state.shared['workstreams.statusFilter'] = ['blocked'];
  state.shared['workstreams.collapsed'] = ['space:parent'];
  let root = render();
  assert.ok(findElement(root, 'space-parent'));
  assert.equal(findElement(root, 'space-parent').styles.opacity, undefined);
  assert.equal(findElement(root, 'space-child'), null);
  root = render(100);
  assert.equal(findElement(root, 'status-filters'), null);
  assert.ok(findElement(root, 'space-parent'));
  assert.equal(findElement(root, 'space-q'), null);
  assert.equal(findElement(root, 'space-child'), null);
});

test('a zero-count filter remains clickable and offers Show all when nothing matches', () => {
  const { state, render } = statusFilterFixture();
  state.agents = [];
  let root = render();
  const chip = findElement(root, 'status-filter-checked');
  assert.equal(textContent(chip), 'Checked 0');
  assert.deepEqual(chip.styles.text_color, ['dim']);
  chip.handlers.on_click({}, cx);
  root = render();
  assert.match(textContent(findElement(root, 'status-empty')), /No workstreams match/);
  findElement(root, 'status-show-all').handlers.on_click({}, cx);
  assert.deepEqual(state.shared['workstreams.statusFilter'], []);
  assert.ok(findElement(render(), 'space-parent'));
});

test('the status filter does not alter the PRs tab', () => {
  const { state, render } = filterFixture();
  const prsRoot = render();
  const ids = listIds(prsRoot), text = textContent(findElement(prsRoot, 'workstream-list'));
  state.shared['workstreams.tab'] = 'projects';
  state.shared['workstreams.statusFilter'] = ['checked'];
  let root = render();
  assert.ok(findElement(root, 'status-empty'));
  assert.equal(findElement(root, 'space-c'), null);
  state.shared['workstreams.tab'] = 'prs';
  root = render();
  assert.equal(findElement(root, 'status-filters'), null);
  assert.deepEqual(listIds(root), ids);
  assert.equal(textContent(findElement(root, 'workstream-list')), text);
});

test('a spaceless ancestor is dimmed when open and matches its rollup when folded', () => {
  const { state, view } = fixture([
    { id: 'leaf', name: 'P: folder: leaf', machine: null, tabs: [{ id: 'tab' }] },
    { id: 'sibling', name: 'P: sibling', machine: null, tabs: [] },
  ]);
  state.agents = [{ address: 't', space: 'leaf', tab: 'tab', pane: 'pane', status: 'blocked' }];
  state.shared['workstreams.statusFilter'] = ['blocked'];
  const key = derivedKey('P', 'P: folder');
  let root = renderFixture(view, state);
  assert.deepEqual(findElement(root, `space-${key}`).styles.opacity, [0.5]);
  assert.ok(findElement(root, 'space-leaf'));
  state.shared['workstreams.collapsed'] = [key];
  root = renderFixture(view, state);
  assert.equal(findElement(root, `space-${key}`).styles.opacity, undefined);
  assert.equal(findElement(root, 'space-leaf'), null);
});

test('the rail can reveal the other agents of a filtered workstream', () => {
  const { state, render } = statusFilterFixture();
  state.shared['workstreams.statusFilter'] = ['blocked'];
  let root = render(100);
  assert.ok(findElement(root, 'agent-blocked'));
  assert.equal(findElement(root, 'agent-idle'), null);
  findElement(root, 'status-more-child').handlers.on_click({}, cx);
  root = render(100);
  assert.ok(findElement(root, 'agent-idle'));
  assert.ok(findElement(root, 'terminal-shell'));
});

test('any matching agent shows its workstream even when a higher-priority agent does not match', () => {
  const { state, render } = statusFilterFixture();
  state.shared['workstreams.statusFilter'] = ['idle'];
  const root = render();
  assert.ok(findElement(root, 'space-child'));
  assert.equal(findElement(root, 'space-child').styles.opacity, undefined);
  assert.ok(findElement(root, 'agent-idle'));
  assert.equal(findElement(root, 'agent-blocked'), null);
});

test('keyboard navigation skips filtered workstreams in both directions', () => {
  const { state, view, render } = statusFilterFixture();
  state.shared['workstreams.statusFilter'] = ['blocked'];
  render();
  state.focus = { space: 'child' };
  view.stepSpace(1);
  assert.deepEqual(state.commands.at(-1), { name: 'space.select', args: { id: 'task' } });
  state.focus = { space: 'task' };
  view.stepSpace(-1);
  assert.deepEqual(state.commands.at(-1), { name: 'space.select', args: { id: 'child' } });
});

test('filtered drag edges use visible panes when hidden panes surround or separate them', () => {
  {
    const { state, view, begin } = terminalDragFixture();
    state.shared['workstreams.statusFilter'] = ['idle'];
    state.panes[4].tab = 'b1';
    [state.panes[3], state.panes[4]] = [state.panes[4], state.panes[3]];
    begin('agent-a1', 'agent-b1', 1);
    view.drop(cx);
    assert.deepEqual(state.overlays[0].props.position, { tab: 'b1', place: 'before' });
  }
  {
    const { state, view, begin } = terminalDragFixture();
    state.shared['workstreams.statusFilter'] = ['idle'];
    state.panes[1].tab = 'a1'; state.agents[1].tab = 'a1'; state.panes[2].tab = 'a1';
    [state.panes[1], state.panes[2]] = [state.panes[2], state.panes[1]];
    begin('agent-a1', 'agent-a2', 29);
    view.drop(cx);
    assert.deepEqual(state.commands, [{ name: 'pane.swap', args: { pane: 'pa1', target: 'pa2' } }]);
  }
});

test('a hidden shell alone can be revealed with more', () => {
  const { state, render } = statusFilterFixture();
  state.agents = state.agents.filter(agent => agent.address !== 'idle');
  state.shared['workstreams.statusFilter'] = ['blocked'];
  let root = render();
  assert.equal(textContent(findElement(root, 'status-more-child')), '1 more');
  assert.equal(findElement(root, 'terminal-shell'), null);
  findElement(root, 'status-more-child').handlers.on_click({}, cx);
  root = render();
  assert.ok(findElement(root, 'terminal-shell'));
});

test('folded folders and folded leaf tickets stay closed under a status filter', () => {
  const { state, view, render } = statusFilterFixture();
  view.notes = [{ path: '/parent.md', file: 'parent', spaces: ['P: folder'], links: [], link: 'https://example.atlassian.net/browse/FOO-1' },
    { path: '/child.md', file: 'child', spaces: ['P: folder: child'], links: [], link: 'https://example.atlassian.net/browse/FOO-2' }];
  view.tickets = { 'FOO-1': { status: 'Open' }, 'FOO-2': { status: 'Open' } };
  state.shared['workstreams.statusFilter'] = ['working', 'blocked'];
  state.shared['workstreams.collapsed'] = ['space:parent'];
  let root = render();
  assert.ok(findElement(root, 'space-parent'));
  assert.equal(findElement(root, 'agent-working'), null);
  assert.equal(findElement(root, 'status-more-parent'), null);
  assert.equal(findElement(root, 'tickets-space-parent'), null);
  assert.equal(findElement(root, 'space-child'), null);
  root = render(100);
  assert.equal(findElement(root, 'agent-working'), null);
  state.shared['workstreams.collapsed'] = [];
  root = render();
  assert.ok(findElement(root, 'space-child'));
  assert.equal(findElement(root, 'tickets-space-child'), null);
  assert.ok(JSON.parse(view.snapshot).workstreams.find(item => item.space === 'child').tickets.length);
});

test('rail empty state is compact and can clear the filter', () => {
  const { state, render } = statusFilterFixture();
  state.shared['workstreams.statusFilter'] = ['checked'];
  state.agents = [];
  const root = render(44), empty = findElement(root, 'status-empty');
  assert.match(textContent(empty), /No matches/);
  assert.equal(empty.children[0], 'No');
  assert.equal(textContent(empty.children[1]), 'matches');
  assert.deepEqual(empty.styles.text_center, []);
  assert.deepEqual(empty.styles.px, [2]);
  findElement(root, 'status-show-all').handlers.on_click({}, cx);
  assert.deepEqual(state.shared['workstreams.statusFilter'], []);
  assert.ok(findElement(render(44), 'space-parent'));
});

test('loading machines do not contribute agents to rows, counts, badge or rollups', () => {
  const { state, view, render } = statusFilterFixture();
  state.spaces.push({ id: 'ws/remote', name: 'P: remote', machine: 'ws', tabs: [{ id: 'tr' }] });
  state.machines[1].layout = 'loading';
  state.agents.find(agent => agent.address === 'ws/offline').status = 'blocked';
  state.shared['workstreams.statusFilter'] = ['blocked'];
  const root = render();
  assert.equal(textContent(findElement(root, 'status-filter-blocked')), 'Needs you 2');
  assert.equal(findElement(root, 'space-ws/remote'), null);
  assert.equal(findElement(root, 'agent-ws/offline'), null);
  assert.equal(state.badge, '2');
  const remote = JSON.parse(view.snapshot).workstreams.find(item => item.space === 'ws/remote');
  assert.equal(remote.offline, true);
  assert.equal(remote.status, null);
  assert.deepEqual(remote.agents, []);
  state.shared['workstreams.statusFilter'] = [];
  const unfiltered = render();
  assert.match(textContent(findElement(unfiltered, 'space-ws/remote')), /offline/);
  assert.equal(findElement(unfiltered, 'agent-ws/offline'), null);
  state.agents = state.agents.filter(agent => agent.address === 'ws/offline');
  const isolated = render();
  assert.equal(textContent(findElement(isolated, 'status-filter-all')), 'All 0');
  assert.doesNotMatch(textContent(findElement(isolated, 'project-name-P')), /●/);
  assert.equal(state.badge, '');
});

test('a filtered-away drop target cannot draw a line or receive a stale drop', () => {
  const { state, view, render } = statusFilterFixture();
  let root = render();
  findElement(root, 'space-parent').handlers.left(press);
  root.handlers.on_window_mouse_move(dragTo, cx);
  root = render();
  findElement(root, 'space-sibling').handlers.on_mouse_move(over(29), cx);
  assert.equal(view.hoveredDrop.place, 'after');
  state.shared['workstreams.statusFilter'] = ['working'];
  root = render();
  assert.equal(findElement(root, 'space-sibling'), null);
  assert.equal(findElement(root, 'drop-line'), null);
  view.drop(cx);
  assert.deepEqual(state.commands, []);
});

test('CLI ls lists all workstreams from a filtered sidebar snapshot', t => {
  const { state, view, render } = statusFilterFixture();
  state.shared['workstreams.statusFilter'] = ['working'];
  const root = render();
  assert.ok(findElement(root, 'space-parent'));
  assert.equal(findElement(root, 'space-sibling'), null);
  const dir = mkdtempSync(join(tmpdir(), 'workstreams-filter-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'state.json');
  writeFileSync(path, view.snapshot);
  let output = '';
  assert.equal(cliMain(['ls', '--file', path], {}, line => { output = line; }), 0);
  assert.match(output, /P: folder/);
  assert.match(output, /P: sibling/);
  assert.match(output, /Task/);
});

function searchState(value = '') {
  return { value: () => value, set_value(next) { value = next; } };
}

test('search combines with status chips and reveals dimmed ancestors without persisting', () => {
  const { state, view, render } = statusFilterFixture();
  view.searchInput = searchState('CHILD');
  state.shared['workstreams.statusFilter'] = ['blocked'];
  state.shared['workstreams.collapsed'] = ['space:parent'];
  let root = render();
  assert.ok(findElement(root, 'space-child'));
  assert.deepEqual(findElement(root, 'space-parent').styles.opacity, [0.5]);
  assert.equal(findElement(root, 'space-task'), null);
  assert.equal(findElement(root, 'space-sibling'), null);
  assert.equal(state.shared['workstreams.search'], undefined);
  findElement(root, 'workstream-search-clear').handlers.on_click({}, cx);
  assert.equal(view.searchInput.value(), '');
  view.searchInput.set_value('sibling');
  root = render();
  assert.ok(findElement(root, 'status-empty'));
  root.handlers.on_key_down({ key: 'escape' }, { notify() {}, stop_propagation() {} });
  assert.equal(view.searchInput.value(), '');
  assert.deepEqual(state.shared['workstreams.statusFilter'], ['blocked']);
});

test('archiving a workstream with an agent that needs you asks, then closes its tabs; unarchiving reopens nothing', () => {
  const { state, view, render } = statusFilterFixture();
  const eventCx = { notify() {}, stop_propagation() {} }, focus = { focus() {} };
  let root = render();
  findElement(root, 'space-child').handlers.right({}, eventCx);
  let props = state.overlays.at(-1).props;
  assert.equal(WorkstreamDialog.prototype.menuItems.call({ menu: 'space', p: props, project: props.project }).find(item => item.action === 'archive').label, 'Archive');
  new WorkstreamDialog({ ...props, overlay: 'overlay' }, { focus_handle: () => focus }).choose('archive', cx);
  assert.equal(state.overlays.at(-1).props.menu, 'archive-confirm');
  assert.equal(state.shared['workstreams.archived'], undefined, 'nothing is archived before the answer');
  const cancelled = new WorkstreamDialog({ ...state.overlays.at(-1).props, overlay: 'overlay' }, { focus_handle: () => focus });
  findElement(cancelled.render(), 'workstreams-cancel-archive').handlers.on_click({}, cx);
  assert.equal(state.shared['workstreams.archived'], undefined);
  assert.deepEqual(state.commands, []);
  const confirm = new WorkstreamDialog({ ...state.overlays.at(-1).props, overlay: 'overlay' }, { focus_handle: () => focus });
  assert.match(textContent(confirm.render()), /Archive “P: folder: child”\?.*This closes 1 tab; 1 agent is still working or needs you\./);
  confirm.submit(cx);
  assert.deepEqual(state.commands, [{ name: 'space.close', args: { id: 'child', confirmed: true } }]);
  state.commands = [];
  root = render();
  assert.ok(findElement(root, 'archive-group'));
  assert.equal(findElement(root, 'space-child'), null);
  assert.equal(textContent(findElement(root, 'status-filter-all')), 'All 5');
  findElement(root, 'archive-group').handlers.on_click({}, cx);
  root = render();
  findElement(root, 'space-child').handlers.right({}, eventCx);
  props = state.overlays.at(-1).props;
  assert.equal(WorkstreamDialog.prototype.menuItems.call({ menu: 'space', p: props, project: props.project }).find(item => item.action === 'archive').label, 'Unarchive');
  toggleArchive(state, props);
  root = render();
  assert.ok(findElement(root, 'space-child'));
  assert.equal(findElement(root, 'archive-group'), null);
  assert.equal(textContent(findElement(root, 'status-filter-all')), 'All 7');
  assert.deepEqual(state.commands, []);
});

test('archiving a project from its main row asks about a checked ask, then closes every space in it', () => {
  const { state, render } = statusFilterFixture(), eventCx = { notify() {}, stop_propagation() {} }, handle = { focus_handle: () => ({ focus() {} }) };
  findElement(render(), 'space-q').handlers.right({}, eventCx);
  new WorkstreamDialog({ ...state.overlays.at(-1).props, overlay: 'overlay' }, handle).choose('archive', cx);
  assert.deepEqual(state.commands, [], 'a checked ask is still unanswered');
  const confirm = new WorkstreamDialog({ ...state.overlays.at(-1).props, overlay: 'overlay' }, handle);
  assert.match(textContent(confirm.render()), /Archive “Q”\?.*This closes 2 tabs; 1 agent is still working or needs you\./);
  confirm.submit(cx);
  assert.equal(state.shared['workstreams.archived'][JSON.stringify(['\u0000project', 'Q'])], true);
  assert.deepEqual(state.commands.map(({ name, args }) => [name, args.id, args.confirmed]).sort(), [['space.close', 'other', true], ['space.close', 'q', true]]);
});

test('Archive closes at once when every agent is done, and asks when one started working after the menu opened', () => {
  const { state, render } = statusFilterFixture(), eventCx = { notify() {}, stop_propagation() {} }, handle = { focus_handle: () => ({ focus() {} }) };
  findElement(render(), 'space-sibling').handlers.right({}, eventCx);
  const props = state.overlays.at(-1).props;
  state.agents.find(agent => agent.address === 'done').status = 'working';
  new WorkstreamDialog({ ...props, overlay: 'overlay' }, handle).choose('archive', cx);
  assert.equal(state.overlays.at(-1).props.menu, 'archive-confirm');
  assert.deepEqual(state.commands, []);
  state.agents.find(agent => agent.address === 'done').status = 'done';
  new WorkstreamDialog({ ...props, overlay: 'overlay' }, handle).choose('archive', cx);
  assert.deepEqual(state.commands, [{ name: 'space.close', args: { id: 'sibling', confirmed: true } }]);
});

test('a held Enter does not answer the archive question; a fresh press does', () => {
  const { state, render } = statusFilterFixture(), eventCx = { notify() {}, stop_propagation() {} }, handle = { focus_handle: () => ({ focus() {} }) };
  findElement(render(), 'space-child').handlers.right({}, eventCx);
  new WorkstreamDialog({ ...state.overlays.at(-1).props, overlay: 'overlay' }, handle).choose('archive', cx);
  const keys = findElement(new WorkstreamDialog({ ...state.overlays.at(-1).props, overlay: 'overlay' }, handle).render(), 'workstreams-dialog').handlers.on_key_down;
  keys({ key: 'enter', is_held: true }, eventCx);
  assert.deepEqual(state.commands, []);
  keys({ key: 'enter' }, eventCx);
  assert.deepEqual(state.commands, [{ name: 'space.close', args: { id: 'child', confirmed: true } }]);
});

test('an archived remote workstream stays archived once its machine lists no spaces', () => {
  const spaces = [{ id: 'p', name: 'P', machine: null, tabs: [{ id: 'tp' }] }, { id: 'ws/a', name: 'P: a', machine: 'ws', tabs: [{ id: 'ta' }] }];
  const { state, view } = fixture(spaces), eventCx = { notify() {}, stop_propagation() {} };
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  findElement(renderFixture(view, state), 'space-ws/a').handlers.right({}, eventCx);
  toggleArchive(state);
  assert.deepEqual(state.commands, [{ name: 'space.close', args: { id: 'ws/a', confirmed: true } }]);
  state.spaces = [spaces[0]];
  renderFixture(view, state);
  renderFixture(view, state);
  assert.equal(JSON.parse(view.snapshot).workstreams.find(item => item.name === 'P: a').archived, true);
});

test('Archive closes a workstream nested under the row after its menu opened', () => {
  const { state, render } = statusFilterFixture(), eventCx = { notify() {}, stop_propagation() {} };
  findElement(render(), 'space-sibling').handlers.right({}, eventCx);
  state.spaces.push({ id: 'late', name: 'P: sibling: late', machine: null, tabs: [{ id: 'tl' }] });
  new WorkstreamDialog({ ...state.overlays.at(-1).props, overlay: 'overlay' }, { focus_handle: () => ({ focus() {} }) }).choose('archive', cx);
  assert.deepEqual(state.commands.map(({ args }) => args.id).sort(), ['late', 'sibling']);
});

test('the archive question asks again when a tab joined after it was shown', () => {
  const { state, render } = statusFilterFixture(), eventCx = { notify() {}, stop_propagation() {} }, handle = { focus_handle: () => ({ focus() {} }) };
  findElement(render(), 'space-child').handlers.right({}, eventCx);
  new WorkstreamDialog({ ...state.overlays.at(-1).props, overlay: 'overlay' }, handle).choose('archive', cx);
  const shown = new WorkstreamDialog({ ...state.overlays.at(-1).props, overlay: 'overlay' }, handle);
  shown.render();
  state.spaces.push({ id: 'late', name: 'P: folder: child: late', machine: null, tabs: [{ id: 'tl' }] });
  const before = state.overlays.length;
  shown.submit(cx);
  assert.equal(state.overlays.length, before + 1, 'asked again');
  assert.deepEqual(state.commands, []);
  const again = new WorkstreamDialog({ ...state.overlays.at(-1).props, overlay: 'overlay' }, handle);
  assert.match(textContent(again.render()), /This closes 2 tabs/);
  again.submit(cx);
  assert.deepEqual(state.commands.map(({ args }) => args.id).sort(), ['child', 'late']);
});

test('Archive from a spaceless row that gained a space since its menu opened archives and closes nothing', () => {
  const { state } = statusFilterFixture();
  state.agents = [];
  const props = { menu: 'space', space: { name: 'P: folder', group: 'P', machine: null, withoutSpace: true }, archiveKey: JSON.stringify([null, 'P: folder']), archiveGroup: 'P', archived: false, notes: [], overlay: 'overlay' };
  new WorkstreamDialog(props, { focus_handle: () => ({ focus() {} }) }).choose('archive', cx);
  assert.deepEqual(state.commands, []);
  assert.equal(state.shared['workstreams.archived'], undefined);
  assert.match(state.notifications.at(-1).body, /changed since its menu opened/);
});

test('Archive from a row that moved to another project since its menu opened archives and closes nothing', () => {
  const { state } = statusFilterFixture();
  state.agents = [];
  const props = { menu: 'space', space: state.spaces.find(space => space.id === 'sibling'), archiveKey: 'space:sibling', archiveGroup: 'P', archived: false, notes: [], overlay: 'overlay' };
  state.shared['workstreams.projects'] = { sibling: 'Q' };
  new WorkstreamDialog(props, { focus_handle: () => ({ focus() {} }) }).choose('archive', cx);
  assert.deepEqual(state.commands, []);
  assert.equal(state.shared['workstreams.archived'], undefined);
});

test('Archive from a row that lost its space after its menu opened stays inside its project', () => {
  const spaces = [{ id: 'qa', name: 'P: a', machine: null, tabs: [{ id: 'tqa' }] }, { id: 'x', name: 'P: a: x', machine: null, tabs: [{ id: 'tx' }] }, { id: 'y', name: 'P: a: y', machine: null, tabs: [{ id: 'ty' }] }];
  const { state, view } = fixture(spaces);
  state.machines = [{ name: null, layout: 'ready' }];
  state.shared['workstreams.projects'] = { qa: 'Q', y: 'Q' };
  renderFixture(view, state);
  const props = { menu: 'space', space: spaces[0], archiveKey: 'space:qa', archiveGroup: 'Q', archived: false, notes: [], overlay: 'overlay' };
  state.spaces = spaces.slice(1);
  new WorkstreamDialog(props, { focus_handle: () => ({ focus() {} }) }).choose('archive', cx);
  assert.deepEqual(state.commands, [], "neither project's tabs close");
  assert.equal(state.shared['workstreams.archived'], undefined);
});

test('the archive question asks again when a different agent is unsettled than it showed', () => {
  const { state, render } = statusFilterFixture(), eventCx = { notify() {}, stop_propagation() {} }, handle = { focus_handle: () => ({ focus() {} }) };
  findElement(render(), 'space-child').handlers.right({}, eventCx);
  new WorkstreamDialog({ ...state.overlays.at(-1).props, overlay: 'overlay' }, handle).choose('archive', cx);
  const shown = new WorkstreamDialog({ ...state.overlays.at(-1).props, overlay: 'overlay' }, handle);
  assert.match(textContent(shown.render()), /1 agent is still working/);
  state.agents.find(agent => agent.address === 'blocked').status = 'done';
  state.agents.find(agent => agent.address === 'idle').status = 'working';
  shown.render();
  assert.match(textContent(shown.render()), /1 agent is still working/, 'a redraw keeps what it asked about');
  const before = state.overlays.length;
  shown.submit(cx);
  assert.equal(state.overlays.length, before + 1, 'asked again about the agent that started working');
  assert.deepEqual(state.commands, []);
});

test('Archive refuses a row whose name is shared by a row in another project', () => {
  const { state, view } = fixture([{ id: 'x', name: 'P: a: x', machine: null, tabs: [{ id: 'tx' }] }, { id: 'y', name: 'P: a: y', machine: null, tabs: [{ id: 'ty' }] }]);
  state.machines = [{ name: null, layout: 'ready' }];
  state.shared['workstreams.projects'] = { y: 'Q' };
  renderFixture(view, state);
  const props = { menu: 'space', space: { name: 'P: a', group: 'Q', machine: null, withoutSpace: true }, archiveKey: JSON.stringify([null, 'P: a']), archiveGroup: 'Q', archived: false, notes: [], overlay: 'overlay' };
  new WorkstreamDialog(props, { focus_handle: () => ({ focus() {} }) }).choose('archive', cx);
  assert.deepEqual(state.commands, []);
  assert.equal(state.shared['workstreams.archived'], undefined, "P's running row isn't hidden");
  assert.match(state.notifications.at(-1).body, /same name/);
});

test("a new space doesn't inherit a closed same-named space's archive", () => {
  const known = { [JSON.stringify([null, 'P: a'])]: { name: 'P: a', machine: null, project: 'P', archiveId: 'old' } }, archived = { 'space:old': true };
  assert.equal(archivedItemKey({ space: { id: 'new', name: 'P: a', machine: null } }, known, archived), 'space:new');
  assert.equal(archivedItemKey({ space: null, name: 'P: a', machine: null, group: 'P' }, known, archived), 'space:old');
});

test('an archived workstream comes back with Unarchive after its tabs are gone', () => {
  const { state, view, render } = statusFilterFixture(), eventCx = { notify() {}, stop_propagation() {} };
  findElement(render(), 'space-sibling').handlers.right({}, eventCx);
  toggleArchive(state);
  assert.deepEqual(state.commands.map(({ args }) => args.id), ['sibling']);
  state.spaces = state.spaces.filter(space => space.id !== 'sibling');
  render(); render();
  assert.equal(JSON.parse(view.snapshot).workstreams.find(item => item.name === 'P: sibling').archived, true);
  findElement(render(), 'archive-group').handlers.on_click({}, cx);
  const row = findElement(render(), `space-${workstreamKey({ space: null, name: 'P: sibling', group: 'P', machine: null })}`);
  row.handlers.right({}, eventCx);
  toggleArchive(state);
  render();
  assert.equal(JSON.parse(view.snapshot).workstreams.find(item => item.name === 'P: sibling').archived, false);
});

test("a closed space's archive stays with its own project's row", () => {
  const known = { [JSON.stringify(['ws', 'P: a'])]: { name: 'P: a', machine: 'ws', project: 'Other', spaceId: 'ws/a' } }, archived = { 'space:ws/a': true };
  assert.equal(archivedItemKey({ space: null, name: 'P: a', machine: 'ws', group: 'Other' }, known, archived), 'space:ws/a');
  assert.notEqual(archivedItemKey({ space: null, name: 'P: a', machine: 'ws', group: 'P' }, known, archived), 'space:ws/a');
});

test('the PRs tab menu of a workstream archived with its project offers Unarchive', () => {
  const { state, render } = eventFixture(), projectKey = JSON.stringify(['\u0000project', 'P']);
  state.shared['workstreams.archived'] = { [projectKey]: true };
  render();
  state.shared['workstreams.tab'] = 'prs';
  findElement(render(), 'prs-space-c').handlers.right({}, { notify() {}, stop_propagation() {} });
  const props = state.overlays.at(-1).props;
  assert.equal(props.archiveKey, projectKey);
  assert.equal(WorkstreamDialog.prototype.menuItems.call({ menu: 'space', p: props, project: props.project }).find(item => item.action === 'archive').label, 'Unarchive');
});

test('archiving a project counts its busy agents and leaves spaces on a machine that is not ready', () => {
  const { state, render } = statusFilterFixture(), eventCx = { notify() {}, stop_propagation() {} }, focus = { focus() {} };
  state.spaces.push({ id: 'ws/remote', name: 'P: remote', machine: 'ws', tabs: [{ id: 'tr' }] });
  state.machines[1].layout = 'loading';
  findElement(render(), 'project-name-P').handlers.right({}, eventCx);
  const props = state.overlays.at(-1).props;
  new WorkstreamDialog({ ...props, overlay: 'overlay' }, { focus_handle: () => focus }).choose('archive', cx);
  const confirm = new WorkstreamDialog({ ...state.overlays.at(-1).props, overlay: 'overlay' }, { focus_handle: () => focus });
  assert.match(textContent(confirm.render()), /Archive “P”\?.*This closes 3 tabs; 2 agents are still working or need you\./);
  confirm.submit(cx);
  assert.deepEqual(state.commands.map(({ args }) => args.id).sort(), ['child', 'parent', 'sibling']);
});

test('snapshot marks archived rows, descendants and projects for tidy', () => {
  const { state, view, render } = statusFilterFixture();
  state.shared['workstreams.archived'] = { [JSON.stringify([null, 'P: folder'])]: true };
  render();
  let snapshot = JSON.parse(view.snapshot);
  assert.equal(snapshot.workstreams.find(item => item.name === 'P: folder').archived, true);
  assert.equal(snapshot.workstreams.find(item => item.name === 'P: folder: child').archived, true);
  assert.equal(snapshot.workstreams.find(item => item.name === 'P: sibling').archived, false);
  state.shared['workstreams.archived'] = { [JSON.stringify(['\u0000project', 'P'])]: true };
  render();
  snapshot = JSON.parse(view.snapshot);
  assert.equal(snapshot.projects.find(project => project.name === 'P').archived, true);
  assert.ok(snapshot.workstreams.filter(item => item.project === 'P').every(item => item.archived));
});

test('a project archive can be restored from its header', () => {
  const { state, render } = statusFilterFixture(), eventCx = { notify() {}, stop_propagation() {} };
  let root = render();
  findElement(root, 'project-name-P').handlers.right({}, eventCx);
  let props = state.overlays.at(-1).props;
  toggleArchive(state, props);
  assert.deepEqual(state.commands.map(({ args }) => args.id).sort(), ['child', 'parent', 'sibling']);
  state.commands = [];
  root = render();
  assert.equal(findElement(root, 'project-name-P'), null);
  findElement(root, 'archive-group').handlers.on_click({}, cx);
  root = render();
  findElement(root, 'project-name-P').handlers.right({}, eventCx);
  props = state.overlays.at(-1).props;
  assert.equal(props.archived, true);
  toggleArchive(state, props);
  root = render();
  assert.ok(findElement(root, 'project-name-P'));
  assert.deepEqual(state.commands, []);
});

function eventFixture() {
  const result = inboxFixture([{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'c', name: 'P: alpha', machine: null, tabs: [] }]);
  result.state.shared['workstreams.tab'] = 'projects';
  result.view.notes = [{ path: '/alpha.md', file: 'alpha', spaces: ['P: alpha'], links: ['https://github.com/a/b/pull/7'] }];
  const pr = { number: 7, title: 'Fix', state: 'OPEN', headRefName: 'topic', baseRefName: 'main', url: 'https://github.com/a/b/pull/7', statusCheckRollup: [], reviewDecision: null };
  result.view.repos['a/b'] = { at: Date.now(), repo: 'a/b', listFailed: false, pulls: [pr], threads: { 7: 0 } };
  return { ...result, pr };
}

test('PR events diff successful fetches once and survive a sidebar restart', () => {
  const { state, view, render, pr } = eventFixture();
  render(); view.flushPrEvents();
  assert.deepEqual(state.notifications, [], 'the initial observation is silent');
  view.repos['a/b'].threads[7] = 2;
  pr.statusCheckRollup = [{ name: 'test', conclusion: 'FAILURE' }];
  pr.reviewDecision = 'APPROVED';
  render(); view.flushPrEvents();
  assert.equal(state.notifications.length, 3);
  assert.match(state.notifications[0].title, /2 review threads/);
  assert.match(state.notifications[1].title, /Checks failed/);
  assert.match(state.notifications[2].title, /Approved/);
  assert.deepEqual(state.notifications[0].action, { name: 'workstreams.open-pr-target', args: { id: 'c', name: 'P: alpha', machine: null } });
  const saved = structuredClone(state.shared), restarted = eventFixture();
  restarted.state.shared = saved;
  Object.assign(restarted.pr, pr);
  restarted.view.repos['a/b'].threads[7] = 2;
  restarted.render(); restarted.view.flushPrEvents();
  assert.deepEqual(restarted.state.notifications, [], 'unchanged state is silent after restart');
  restarted.view.repos['a/b'].threads[7] = 3;
  restarted.render(); restarted.view.flushPrEvents();
  assert.equal(restarted.state.notifications.length, 1);
  restarted.pr.state = 'MERGED'; restarted.pr.mergedAt = new Date().toISOString();
  restarted.render(); restarted.view.flushPrEvents();
  assert.equal(restarted.state.notifications.length, 2);
  assert.match(restarted.state.notifications[1].title, /Merged/);
  restarted.render(); restarted.view.flushPrEvents();
  assert.equal(restarted.state.notifications.length, 2);
});

test('merged PR hint archives only after a click and disappears for active agents', () => {
  const { state, view, render, pr } = eventFixture();
  pr.state = 'MERGED'; pr.mergedAt = new Date().toISOString();
  let root = render();
  let hint = findElement(root, 'archive-done-c');
  assert.equal(hint.styles.tooltip[0], 'All PRs merged — archive?');
  state.agents = [{ address: 't', space: 'c', status: 'working' }];
  root = render();
  assert.equal(findElement(root, 'archive-done-c'), null);
  state.agents[0].status = 'blocked';
  root = render();
  assert.equal(findElement(root, 'archive-done-c'), null);
  state.agents[0].status = 'idle';
  root = render(); hint = findElement(root, 'archive-done-c');
  state.agents[0].status = 'working';
  hint.handlers.on_click({}, { notify() {}, stop_propagation() {} });
  assert.deepEqual(state.commands, [], 'an agent that got busy after the hint rendered stops it');
  assert.equal(state.shared['workstreams.archived'], undefined);
  state.agents[0].status = 'idle';
  root = render(); hint = findElement(root, 'archive-done-c');
  hint.handlers.on_click({}, { notify() {}, stop_propagation() {} });
  root = render();
  assert.equal(findElement(root, 'space-c'), null);
  assert.ok(findElement(root, 'archive-group'));
  assert.deepEqual(state.commands, [{ name: 'space.close', args: { id: 'c', confirmed: true } }]);
});

test('failed PR fetches do not erase the baseline or announce stale data', () => {
  const { state, view, render, pr } = eventFixture();
  render(); view.flushPrEvents();
  pr.statusCheckRollup = [{ name: 'test', conclusion: 'FAILURE' }];
  view.repos['a/b'].listFailed = true;
  render(); view.flushPrEvents();
  assert.deepEqual(state.notifications, []);
  view.repos['a/b'].listFailed = false;
  render(); view.flushPrEvents();
  assert.equal(state.notifications.length, 1);
  assert.match(state.notifications[0].title, /Checks failed/);
  pr.statusCheckRollup = [];
  render(); view.flushPrEvents();
  pr.statusCheckRollup = [{ name: 'test', conclusion: 'FAILURE' }];
  render(); view.flushPrEvents();
  assert.equal(state.notifications.length, 2, 'a check that fails again is a new event');
});

test('unarchiving a project does not discard a separately archived workstream', () => {
  const { state, render } = statusFilterFixture(), eventCx = { notify() {}, stop_propagation() {} };
  let root = render();
  findElement(root, 'space-child').handlers.right({}, eventCx);
  toggleArchive(state);
  root = render();
  findElement(root, 'project-name-P').handlers.right({}, eventCx);
  toggleArchive(state);
  root = render();
  findElement(root, 'archive-group').handlers.on_click({}, cx);
  root = render();
  findElement(root, 'project-name-P').handlers.right({}, eventCx);
  toggleArchive(state);
  root = render();
  assert.ok(findElement(root, 'project-name-P'));
  assert.ok(findElement(root, 'space-child'), 'the child remains available in the expanded Archive group');
  assert.equal(state.overlays.at(-1).props.archived, true);
  assert.equal(state.shared['workstreams.archived']['space:child'], true);
});

test('the done hint requires at least one PR and every PR to be merged', () => {
  const { view, render, pr } = eventFixture();
  assert.equal(findElement(render(), 'archive-done-c'), null, 'an open PR is not done');
  pr.state = 'MERGED'; pr.mergedAt = new Date().toISOString();
  view.repos['a/b'].pulls.push({ number: 8, title: 'Still open', state: 'OPEN', headRefName: 'next', baseRefName: 'topic', url: 'https://github.com/a/b/pull/8', statusCheckRollup: [], reviewDecision: null });
  assert.equal(findElement(render(), 'archive-done-c'), null, 'an open stack member prevents the hint');
  view.repos['a/b'].pulls = [];
  view.notes[0].links = [];
  assert.equal(findElement(render(), 'archive-done-c'), null, 'no PRs is not done');
});

test('snapshot carries notifications, closed workstreams and note-only empty projects', () => {
  const { state, view } = fixture([{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'a', name: 'P: a', machine: null, tabs: [{ id: 't' }] }]);
  state.machines = [{ name: null, layout: 'ready' }];
  state.shared['workstreams.notifications'] = [{ title: 'hello', body: 'body', at: 1, read: false, details: { name: 'Lead' } }];
  view.notes = [{ path: '/empty.md', file: 'Empty', type: 'project-index', spaces: [], links: [] }];
  renderFixture(view, state);
  state.spaces.pop();
  renderFixture(view, state);
  const snapshot = JSON.parse(view.snapshot), row = snapshot.workstreams.find(item => item.name === 'P: a');
  assert.equal(row.space, null);
  assert.equal(row.tabs, 0);
  assert.equal(row.hadSpace, true);
  assert.ok(Number.isFinite(row.closedAt));
  assert.equal(snapshot.notifications[0].details.name, 'Lead');
  assert.ok(snapshot.projects.some(project => project.name === 'Empty' && project.shown === false));
  assert.ok(!tidy(snapshot).some(item => item.name === 'Empty'), 'tidy skips vault projects the sidebar does not show');
});

test('tidy excludes a closed parent with live remote or archived descendants', () => {
  const { state, view } = fixture([
    { id: 'p', name: 'P', machine: null, tabs: [] },
    { id: 'a', name: 'P: parent', machine: null, tabs: [] },
    { id: 'b', name: 'P: parent: archived', machine: null, tabs: [] },
    { id: 'ws/c', name: 'P: parent: remote', machine: 'ws', tabs: [] },
    { id: 'safe', name: 'P: safe', machine: null, tabs: [] },
  ]);
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  renderFixture(view, state);
  state.spaces = state.spaces.filter(space => !['a', 'b', 'safe'].includes(space.id));
  renderFixture(view, state);
  for (const name of ['P: parent', 'P: parent: archived', 'P: safe']) state.shared['workstreams.known'][JSON.stringify([null, name])].closedAt = 1;
  state.shared['workstreams.archived'] = { [JSON.stringify([null, 'P: parent: archived'])]: true };
  renderFixture(view, state);
  let names = tidy(JSON.parse(view.snapshot)).map(item => item.name);
  assert.ok(!names.includes('P: parent'));
  assert.ok(names.includes('P: safe'));
  state.spaces = state.spaces.filter(space => space.id !== 'ws/c');
  renderFixture(view, state);
  names = tidy(JSON.parse(view.snapshot)).map(item => item.name);
  assert.ok(!names.includes('P: parent'), 'archived descendant remains protected after the remote closes');
});

test('tidy accounts for closing descendants that deletion can still select', () => {
  const { state, view } = fixture([{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'a', name: 'P: parent', machine: null, tabs: [] }, { id: 'b', name: 'P: parent: child', machine: null, tabs: [{ id: 'tab' }] }]);
  state.machines = [{ name: null, layout: 'ready' }];
  renderFixture(view, state);
  state.spaces = state.spaces.filter(space => space.id !== 'a');
  renderFixture(view, state);
  state.shared['workstreams.known'][JSON.stringify([null, 'P: parent'])].closedAt = 1;
  state.shared['workstreams.deleting'] = ['b'];
  renderFixture(view, state);
  const snapshot = JSON.parse(view.snapshot);
  assert.ok(!snapshot.workstreams.some(item => item.space === 'b'));
  assert.ok(!tidy(snapshot).some(item => item.name === 'P: parent'));
});

test('tidy excludes colliding closed rows that delete a live renamed space', () => {
  const { state, view } = fixture([{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'a', name: 'P: old', machine: null, tabs: [] }, { id: 'b', name: 'P: used', machine: null, tabs: [] }]);
  state.machines = [{ name: null, layout: 'ready' }];
  renderFixture(view, state);
  state.spaces.pop();
  renderFixture(view, state);
  state.shared['workstreams.known'][JSON.stringify([null, 'P: used'])].closedAt = 1;
  state.spaces[1] = { ...state.spaces[1], name: 'P: used' };
  renderFixture(view, state);
  const snapshot = JSON.parse(view.snapshot);
  assert.ok(snapshot.workstreams.some(row => row.name === 'P: used' && row.space === null));
  assert.ok(snapshot.workstreams.some(row => row.name === 'P: used' && row.space === 'a'));
  assert.ok(!tidy(snapshot).some(item => item.name === 'P: used'));
});

test('tidy protects an archived hidden identity included in deletion', () => {
  const { state, view } = fixture([{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'ws/other', name: 'P: other', machine: 'ws', tabs: [] }]);
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  const local = JSON.stringify([null, 'P: closed']), remote = JSON.stringify(['ws', 'P: closed']);
  state.shared['workstreams.known'] = {
    [local]: { name: 'P: closed', machine: null, project: 'P', hadSpace: true, closedAt: 1 },
    [remote]: { name: 'P: closed', machine: 'ws', project: 'P' },
  };
  state.shared['workstreams.archived'] = { [remote]: true };
  renderFixture(view, state);
  const snapshot = JSON.parse(view.snapshot);
  assert.ok(snapshot.workstreams.some(item => item.name === 'P: closed' && item.machine === null));
  assert.ok(!tidy(snapshot).some(item => item.name === 'P: closed'));
});

test('snapshot marks changes requested even when a draft has a different icon', () => {
  const pr = { number: 1, title: 'Draft', state: 'OPEN', isDraft: true, reviewDecision: 'CHANGES_REQUESTED', headRefName: 'b1', baseRefName: 'main', url: 'https://github.com/a/b/pull/1' };
  const { view, render } = pullFixture([pr]);
  render();
  const pull = JSON.parse(view.snapshot).workstreams.flatMap(item => item.pulls).find(item => item.number === 1);
  assert.equal(pull.state, '✏️');
  assert.equal(pull.needsYou, true);
});

test('stale unfiled PRs do not appear in CLI needs, while recent ones do', t => {
  t.mock.method(Date, 'now', () => new Date(2026, 11, 20, 12).getTime());
  const { state, view, render } = inboxFixture();
  view.searchPulls.set('first', searchRecord([
    searchPull(9, { reviewDecision: 'CHANGES_REQUESTED', updatedAt: new Date(2026, 11, 2, 12).toISOString() }),
    searchPull(10, { reviewDecision: 'CHANGES_REQUESTED', updatedAt: new Date(2026, 11, 19, 12).toISOString() }),
  ]));
  render();
  const snapshot = JSON.parse(view.snapshot);
  assert.equal(snapshot.unfiledPulls.find(pull => pull.number === 9).needsYou, false);
  assert.equal(snapshot.unfiledPulls.find(pull => pull.number === 10).needsYou, true);
  assert.equal(state.badge, '1');
  const path = join(mkdtempSync(join(tmpdir(), 'herdr-needs-')), 'snapshot.json');
  try {
    writeFileSync(path, JSON.stringify(snapshot));
    let output;
    assert.equal(cliMain(['needs', '--file', path, '--json'], {}, line => output = line), 0);
    assert.deepEqual(JSON.parse(output).pulls.map(pull => pull.number), [10]);
  } finally { rmSync(path, { force: true }); }
});

test('archive follows a loose task by space ID across external rename and name reuse', () => {
  const { state, view, render } = statusFilterFixture(), context = { notify() {}, stop_propagation() {} };
  let root = render();
  findElement(root, 'space-task').handlers.right({}, context);
  toggleArchive(state);
  state.spaces.find(space => space.id === 'task').name = 'Renamed task';
  state.spaces.push({ id: 'replacement', name: 'Task', machine: null, tabs: [] });
  root = render();
  const rows = JSON.parse(view.snapshot).workstreams;
  assert.equal(rows.find(row => row.space === 'task').archived, true);
  assert.equal(rows.find(row => row.space === 'replacement').archived, false);
  assert.ok(findElement(root, 'space-replacement'));
  state.spaces = state.spaces.filter(space => space.id !== 'task');
  view.pruneArchivedTasks();
  assert.equal(state.shared['workstreams.archived']['space:task'], undefined);
  assert.ok(findElement(render(), 'space-replacement'));
});

test('archived workstream remains archived after external rename, closure and reopening', () => {
  const { state, view, render } = eventFixture(), context = { notify() {}, stop_propagation() {} };
  state.machines = [{ name: null, layout: 'ready' }];
  let root = render();
  findElement(root, 'space-c').handlers.right({}, context);
  toggleArchive(state);
  state.spaces.find(space => space.id === 'c').name = 'P: renamed';
  state.spaces.push({ id: 'replacement', name: 'P: alpha', machine: null, tabs: [] });
  render();
  let rows = JSON.parse(view.snapshot).workstreams;
  assert.equal(rows.find(row => row.space === 'c').archived, true);
  assert.equal(rows.find(row => row.space === 'replacement').archived, false);
  state.spaces = state.spaces.filter(space => space.id !== 'c');
  render();
  assert.equal(JSON.parse(view.snapshot).workstreams.find(row => row.name === 'P: renamed').archived, true);
  state.spaces.push({ id: 'reopened', name: 'P: renamed', machine: null, tabs: [] });
  render();
  assert.equal(JSON.parse(view.snapshot).workstreams.find(row => row.space === 'reopened').archived, true);
  root = render();
  findElement(root, 'archive-group').handlers.on_click({}, cx);
  root = render();
  findElement(root, 'space-reopened').handlers.right({}, context);
  toggleArchive(state);
  root = render();
  findElement(root, 'space-reopened').handlers.right({}, context);
  toggleArchive(state);
  state.spaces = state.spaces.filter(space => space.id !== 'reopened');
  render();
  assert.equal(JSON.parse(view.snapshot).workstreams.find(row => row.name === 'P: renamed').archived, true, 'a second archive survives closure too');
});

test('an external rename into an archived closed name preserves both archive identities', () => {
  const { state, view } = fixture([{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'a', name: 'P: old', machine: null, tabs: [] }, { id: 'b', name: 'P: used', machine: null, tabs: [] }]);
  state.machines = [{ name: null, layout: 'ready' }];
  const context = { notify() {}, stop_propagation() {} }, render = () => renderFixture(view, state);
  let root = render();
  findElement(root, 'space-b').handlers.right({}, context);
  toggleArchive(state);
  render();
  state.spaces = state.spaces.filter(space => space.id !== 'b');
  render();
  state.spaces.find(space => space.id === 'a').name = 'P: used';
  root = render();
  let rows = JSON.parse(view.snapshot).workstreams.filter(row => row.name === 'P: used');
  assert.equal(rows.find(row => row.space === 'a').archived, false);
  assert.equal(rows.find(row => row.space === null).archived, true);
  findElement(root, 'space-a').handlers.right({}, context);
  assert.equal(state.overlays.at(-1).props.archived, false);
  toggleArchive(state);
  root = render();
  findElement(root, 'archive-group').handlers.on_click({}, cx);
  root = render();
  findElement(root, 'space-a').handlers.right({}, context);
  assert.equal(state.overlays.at(-1).props.archived, true);
  toggleArchive(state);
  render();
  rows = JSON.parse(view.snapshot).workstreams.filter(row => row.name === 'P: used');
  assert.equal(rows.find(row => row.space === 'a').archived, false);
  assert.equal(rows.find(row => row.space === null).archived, true);
});

test('search-revealed descendants remain reachable by sidebar navigation', () => {
  const { state, view, render } = statusFilterFixture();
  state.shared['workstreams.collapsed'] = ['space:parent'];
  state.shared['workstreams.statusFilter'] = ['blocked'];
  view.searchInput = searchState('child');
  assert.ok(findElement(render(), 'space-child'));
  assert.equal(view.sidebarOrder.find(row => row.id === 'child').hidden, false);
});

test('a second failing check is a new PR event even when another remains red', () => {
  const { state, view, render, pr } = eventFixture();
  pr.statusCheckRollup = [{ name: 'lint', conclusion: 'FAILURE' }];
  render(); view.flushPrEvents();
  pr.statusCheckRollup.push({ name: 'build', conclusion: 'FAILURE' });
  render(); view.flushPrEvents();
  assert.equal(state.notifications.length, 1);
  assert.match(state.notifications[0].title, /Checks failed/);
  render(); view.flushPrEvents();
  assert.equal(state.notifications.length, 1);
});

test('PR events wait for an owner nudge and announce only when it fails', async () => {
  for (const code of [0, 1]) {
    const { state, view, render, pr } = eventFixture();
    render(); view.flushPrEvents();
    let finish;
    state.hc = () => new Promise(resolve => { finish = () => resolve({ code }); });
    pr.statusCheckRollup = [{ name: 'lint', conclusion: 'FAILURE' }];
    view.repos['a/b'].threads[7] = 1;
    const jobs = [], context = { notify() {}, spawn(work) { jobs.push(work(context)); } };
    view.nudgeOwners([{ repo: 'a/b', branch: 'topic', terminal: 't1', space: 'c', spaceName: 'P: alpha' }], [{ address: 't1', status: 'idle' }], [{ address: 't1', name: 'OMP' }], context);
    render(); view.flushPrEvents();
    assert.deepEqual(state.notifications, [], 'wait for the send result');
    finish(); await Promise.all(jobs);
    if (code === 0) {
      assert.equal(state.notifications.length, 1);
      assert.match(state.notifications[0].title, /^Told /);
      assert.match(state.notifications[0].body, /lint/);
      assert.match(state.notifications[0].body, /review thread/);
    } else {
      assert.equal(state.notifications.length, 2);
      assert.ok(state.notifications.some(item => /Checks failed/.test(item.title)));
      assert.ok(state.notifications.some(item => /review thread/.test(item.title)));
    }
  }
});

test('project PR events target the existing project space', () => {
  const { state, view, render, pr } = eventFixture();
  view.notes = [{ path: '/p.md', file: 'P', type: 'project-index', spaces: [], links: ['https://github.com/a/b/pull/7'] }];
  render(); view.flushPrEvents();
  pr.reviewDecision = 'APPROVED';
  render(); view.flushPrEvents();
  assert.deepEqual(state.notifications[0].action, { name: 'workstreams.open-pr-target', args: { id: 'p', name: 'P', machine: null } });
});

test('done hint accounts for descendant PRs and active agents before archiving', () => {
  const { state, view, render, pr } = eventFixture();
  state.spaces.push({ id: 'd', name: 'P: alpha: nested', machine: null, tabs: [] });
  view.notes.push({ path: '/nested.md', file: 'nested', spaces: ['P: alpha: nested'], links: ['https://github.com/a/b/pull/8'] });
  const child = { ...pr, number: 8, url: 'https://github.com/a/b/pull/8', headRefName: 'other' };
  view.repos['a/b'].pulls.push(child);
  pr.state = 'MERGED'; pr.mergedAt = new Date().toISOString();
  assert.equal(findElement(render(), 'archive-done-c'), null);
  child.state = 'MERGED'; child.mergedAt = new Date().toISOString();
  assert.ok(findElement(render(), 'archive-done-c'));
  state.agents = [{ address: 'worker', space: 'd', status: 'working' }];
  assert.equal(findElement(render(), 'archive-done-c'), null);
});

test('archived tasks on unavailable machines are retained until the machine is ready', () => {
  const { state, view } = statusFilterFixture();
  state.shared['workstreams.archived'] = { 'space:ws/task': { task: true, machine: 'ws' } };
  view.pruneArchivedTasks();
  assert.ok(state.shared['workstreams.archived']['space:ws/task']);
  state.machines[1].layout = 'ready';
  state.spaces.push({ id: 'ws/other', name: 'Other', machine: 'ws', tabs: [] });
  view.pruneArchivedTasks();
  assert.equal(state.shared['workstreams.archived']['space:ws/task'], undefined);
});

test('done hint includes open PRs assigned directly to a project', () => {
  const { state, view, render, pr } = eventFixture();
  pr.state = 'MERGED'; pr.mergedAt = new Date().toISOString();
  const projectPr = { ...pr, number: 8, url: 'https://github.com/a/b/pull/8', state: 'OPEN', mergedAt: null, headRefName: 'project' };
  view.repos['a/b'].pulls.push(projectPr);
  state.shared['workstreams.prs'] = { 'a/b#8': { project: 'P' } };
  assert.equal(findElement(render(), 'archive-done-p'), null);
  projectPr.state = 'MERGED'; projectPr.mergedAt = new Date().toISOString();
  assert.ok(findElement(render(), 'archive-done-p'));
});

test('a spaceless workstream PR notification does not target its project space', () => {
  const { state, view, render, pr } = eventFixture();
  state.machines = [{ name: null, layout: 'ready' }];
  render(); view.flushPrEvents();
  state.spaces = state.spaces.filter(space => space.id !== 'c');
  pr.reviewDecision = 'APPROVED';
  render(); view.flushPrEvents();
  assert.deepEqual(state.notifications[0].action, { name: 'workstreams.open-pr-target', args: { id: null, name: 'P: alpha', machine: null } });
});

function machineFixture() {
  const spaces = [
    { id: 'lead', name: 'P: lead', machine: null, tabs: [{ id: 'lead-tab' }] },
    { id: 'ws/child', name: 'P: lead: remote', machine: 'ws', tabs: [{ id: 'ws/tab' }] },
    { id: 'ws2/other', name: 'P: other', machine: 'ws2', tabs: [{ id: 'ws2/tab' }] },
    { id: 'task', name: 'Local task', machine: null, tabs: [] },
  ];
  const { state, view } = fixture(spaces);
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }, { name: 'ws2', layout: 'ready' }];
  state.agents = [
    { address: 'lead-agent', space: 'lead', tab: 'lead-tab', pane: 'lead-pane', status: 'working', title: 'Lead' },
    { address: 'ws/blocked', space: 'ws/child', tab: 'ws/tab', pane: 'ws/p1', status: 'blocked', title: 'Remote agent' },
    { address: 'ws/idle', space: 'ws/child', tab: 'ws/tab', pane: 'ws/p2', status: 'idle', title: 'Other agent' },
    { address: 'ws2/done', space: 'ws2/other', tab: 'ws2/tab', pane: 'ws2/p', status: 'done', title: 'Other machine' },
  ];
  state.terminals = state.agents.map(agent => ({ address: agent.address }));
  state.panes = [{ terminal: 'ws/shell', tab: 'ws/tab', pane: 'ws/ps', name: 'remote shell' }];
  state.shared['workstreams.expanded'] = ['space:ws/child', 'space:ws2/other'];
  return { state, view, render: width => renderFixture(view, state, width) };
}

function hasMachineTag(node, machine) {
  if (!node || typeof node !== 'object') return false;
  return (node.children?.length === 1 && node.children[0] === machine && node.styles?.bg?.[0] === 'raised')
    || [...(node.children ?? [])].some(child => hasMachineTag(child, machine));
}

test('remote workstream, task, agent and shell rows have machine pills, unlike laptop rows', () => {
  const { state, render } = machineFixture();
  state.spaces.push({ id: 'ws/task', name: 'Remote task', machine: 'ws', tabs: [] });
  const root = render();
  for (const id of ['space-ws/child', 'space-ws/task', 'agent-ws/blocked', 'agent-ws/idle', 'terminal-ws/shell']) {
    assert.ok(hasMachineTag(findElement(root, id), 'ws'), id);
  }
  assert.ok(hasMachineTag(findElement(root, 'agent-ws2/done'), 'ws2'));
  assert.equal(hasMachineTag(findElement(root, 'space-lead'), 'ws'), false);
  assert.equal(hasMachineTag(findElement(root, 'agent-lead-agent'), 'ws'), false);
});

test('only a real remote folder gets a pill, including while offline', () => {
  const { state, view, render } = machineFixture();
  state.spaces.push({ id: 'ws/folder', name: 'P: folder', machine: 'ws', tabs: [] });
  state.spaces.push({ id: 'ws/leaf', name: 'P: implied: leaf', machine: 'ws', tabs: [] });
  render();
  state.spaces = state.spaces.filter(space => space.id !== 'ws/folder');
  let root = render();
  const folder = `space-${workstreamKey({ space: null, group: 'P', name: 'P: folder', machine: 'ws' })}`;
  const implied = `space-${workstreamKey({ space: null, group: 'P', name: 'P: implied', machine: 'ws' })}`;
  assert.ok(hasMachineTag(findElement(root, folder), 'ws'));
  assert.equal(hasMachineTag(findElement(root, implied), 'ws'), false);
  state.spaces = state.spaces.filter(space => space.machine !== 'ws');
  state.machines.find(machine => machine.name === 'ws').layout = 'unavailable';
  root = render();
  assert.ok(hasMachineTag(findElement(root, folder), 'ws'));
  assert.match(textContent(findElement(root, folder)), /offline/);
  assert.equal(hasMachineTag(findElement(root, implied), 'ws'), false);
  assert.ok(JSON.parse(view.snapshot).workstreams.find(item => item.name === 'P: folder').offline);
});

test('rail tooltips name remote machines without rendering pills', () => {
  const { render } = machineFixture(), root = render(100);
  for (const id of ['space-ws/child', 'agent-ws/blocked', 'terminal-ws/shell']) {
    const row = findElement(root, id);
    assert.match(row.styles.tooltip[0], /ws/);
    assert.equal(hasMachineTag(row, 'ws'), false);
  }
  assert.doesNotMatch(findElement(root, 'space-lead').styles.tooltip[0], / · ws/);
  assert.equal(findElement(root, 'machine-filters'), null);
});

test('machine chips count live and offline workstreams, persist multi-selection and hide for one machine', () => {
  const { state, view, render } = machineFixture();
  render();
  state.spaces = state.spaces.filter(space => space.machine !== 'ws2');
  state.machines.find(machine => machine.name === 'ws2').layout = 'unavailable';
  let root = render();
  for (const [id, text] of [['all', 'All 4'], ['laptop', 'Laptop 2'], ['remote-ws', 'ws 1'], ['remote-ws2', 'ws2 1']]) {
    assert.equal(textContent(findElement(root, `machine-filter-${id}`)), text);
  }
  findElement(root, 'machine-filter-remote-ws').handlers.on_click({}, cx);
  root = render();
  findElement(root, 'machine-filter-laptop').handlers.on_click({}, cx);
  root = render();
  assert.deepEqual(state.shared['workstreams.machineFilter'], ['ws', null]);
  assert.deepEqual(JSON.parse(view.snapshot).machineFilter, ['ws', null]);
  const saved = JSON.parse(JSON.stringify(state.shared)), restarted = fixture(state.spaces);
  restarted.state.shared = saved; restarted.state.machines = state.machines;
  restarted.state.agents = state.agents; restarted.state.panes = state.panes; restarted.state.terminals = state.terminals;
  root = renderFixture(restarted.view, restarted.state);
  assert.deepEqual(JSON.parse(restarted.view.snapshot).machineFilter, ['ws', null]);
  assert.deepEqual(findElement(root, 'machine-filter-remote-ws').styles.bg, ['selected']);
  findElement(root, 'machine-filter-all').handlers.on_click({}, cx);
  assert.deepEqual(restarted.state.shared['workstreams.machineFilter'], []);
  const single = fixture([{ id: 'only', name: 'Only', machine: null, tabs: [] }]);
  assert.equal(findElement(renderFixture(single.view, single.state), 'machine-filters'), null);
});

test('machine, status and search intersect while ancestors remain dim and agents follow their machine', () => {
  const { state, view, render } = machineFixture();
  state.shared['workstreams.machineFilter'] = ['ws'];
  state.shared['workstreams.statusFilter'] = ['blocked'];
  view.searchInput = searchState('remote');
  let root = render();
  assert.deepEqual(findElement(root, 'space-lead').styles.opacity, [0.5]);
  assert.ok(findElement(root, 'space-ws/child'));
  assert.ok(findElement(root, 'agent-ws/blocked'));
  assert.equal(findElement(root, 'agent-lead-agent'), null);
  assert.equal(findElement(root, 'agent-ws/idle'), null);
  assert.equal(findElement(root, 'space-ws2/other'), null);
  findElement(root, 'status-more-ws/child').handlers.on_click({}, cx);
  root = render();
  assert.ok(findElement(root, 'agent-ws/idle'));
  assert.equal(findElement(root, 'agent-lead-agent'), null);
  view.searchInput.set_value('other');
  root = render();
  assert.ok(findElement(root, 'status-empty'));
  findElement(root, 'status-show-all').handlers.on_click({}, cx);
  assert.deepEqual(state.shared['workstreams.machineFilter'], []);
  assert.deepEqual(state.shared['workstreams.statusFilter'], []);
  assert.equal(view.searchInput.value(), '');
});

test('machine filtering keeps navigation and drag targets in visible order', () => {
  const { state, view, render } = machineFixture();
  state.shared['workstreams.machineFilter'] = ['ws'];
  let root = render();
  assert.equal(findElement(root, 'space-ws2/other'), null);
  state.focus = { space: 'lead' };
  view.stepSpace(1);
  assert.deepEqual(state.commands.at(-1), { name: 'space.select', args: { id: 'ws/child' } });
  state.focus = { space: 'ws/child' };
  view.stepSpace(-1);
  assert.deepEqual(state.commands.at(-1), { name: 'space.select', args: { id: 'lead' } });
  findElement(root, 'space-ws/child').handlers.left(press);
  root.handlers.on_window_mouse_move(dragTo, cx);
  state.shared['workstreams.machineFilter'] = ['ws2'];
  root = render();
  assert.equal(findElement(root, 'space-ws/child'), null);
  assert.equal(view.hoveredDrop, null);
});

test('folded status rollups do not borrow a different machine’s agent', () => {
  const { state, render } = machineFixture();
  state.shared['workstreams.collapsed'] = ['space:lead'];
  state.shared['workstreams.machineFilter'] = [null];
  state.shared['workstreams.statusFilter'] = ['blocked'];
  let root = render();
  assert.equal(findElement(root, 'space-lead'), null);
  assert.ok(findElement(root, 'status-empty'));
  state.shared['workstreams.machineFilter'] = ['ws'];
  root = render();
  assert.deepEqual(findElement(root, 'space-lead').styles.opacity, [0.5]);
  assert.equal(findElement(root, 'space-ws/child'), null);
});

test('archived workstreams do not count by machine but retain their tag and rail tooltip', () => {
  const { state, view, render } = machineFixture();
  state.shared['workstreams.archived'] = { 'space:ws2/other': true };
  view.archiveOpen = true;
  let root = render();
  assert.equal(textContent(findElement(root, 'machine-filter-all')), 'All 3');
  assert.equal(findElement(root, 'machine-filter-remote-ws2'), null);
  assert.equal(textContent(findElement(root, 'machine-filter-remote-ws')), 'ws 1');
  assert.ok(hasMachineTag(findElement(root, 'space-ws2/other'), 'ws2'));
  root = render(100);
  const row = findElement(root, 'space-ws2/other');
  assert.match(row.styles.tooltip[0], /ws2/);
  assert.equal(hasMachineTag(row, 'ws2'), false);
});

test('machine filtering does not alter the PRs tab', () => {
  const { state, render } = filterFixture();
  const unfiltered = render(), ids = listIds(unfiltered);
  state.shared['workstreams.machineFilter'] = ['ws'];
  const root = render();
  assert.equal(findElement(root, 'machine-filters'), null);
  assert.deepEqual(listIds(root), ids);
});
