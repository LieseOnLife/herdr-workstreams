import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const modules = {
  "gpui-kit": `
    export class View {}
    function element() {
      const object = { children: [], handlers: {}, styles: {} };
      const proxy = new Proxy(object, { get(target, key) {
        if (key === 'children') return new Proxy(items => { target.children.push(...items); return proxy; }, { get(_fn, prop) { return target.children[prop]; } });
        if (key in target) return target[key];
        if (key === 'child') return child => { target.children.push(child); return proxy; };
        if (key === 'when') return (condition, fn) => { if (condition) fn(proxy); return proxy; };
        if (key === 'on_mouse_down' || key === 'on_mouse_up') return (button, fn) => { target.handlers[key + '-' + button] = fn; return proxy; };
        if (String(key).startsWith('on_')) return fn => { target.handlers[key] = fn; return proxy; };
        return (...args) => { if (key === 'id') target.id = args[0]; else target.styles[key] = args; return proxy; };
      }});
      return proxy;
    }
    export const div = element, image = element;
  `,
  "gpui-base": `
    import { div } from 'gpui-kit';
    export const v_flex = div, h_flex = div;
    export const VirtualListScrollHandle = { new: () => ({ y: 0, height: 0, offset() { return {y: this.y}; }, viewport_size() { return {height: this.height}; } }) };
    export const Scrollbar = { vertical: () => div() };
    export function v_virtual_list(id, count, sizes, key, render) {
      const list = div().id(id); list.count = count; list.sizes = sizes; list.key = key; list.renderRows = render; return list;
    }
  `,
  herdr: `
    const s = () => globalThis.__notificationsTest;
    export const props = () => s().props, checking = () => false;
    export const shared = key => s().shared[key], setShared = (key, value) => { s().shared[key] = value; };
    export const run = (name, args) => s().commands.push({name, args});
    export const notify = value => s().notifications.push(value);
    export const closeOverlay = id => s().closed.push(id);
    export const theme = () => ({ blocked: 'pink', working: 'orange', done: 'green', accent: 'blue', muted: 'muted', dim: 'dim', background: 'background', foreground: 'foreground', hover: 'hover', selected: 'selected', popover: 'popover' });
    export const layout = () => s().layout, window = () => s().window;
    export const agents = () => s().agents, panes = () => s().panes, spaces = () => s().spaces, terminals = () => s().terminals;
    export const settings = () => ({ zoom: s().zoom });
    export const openOverlay = spec => { if (s().failOpen) throw new Error('unavailable'); const id = 'host-' + (s().overlays.length + 1); s().overlays.push({ id, spec }); return id; };
  `,
};
registerHooks({ resolve(specifier, context, next) {
  if (modules[specifier]) return { url: `data:text/javascript,${encodeURIComponent(modules[specifier])}`, shortCircuit: true };
  return next(specifier, context);
} });
const { default: Toast } = await import('../mods/workstreams-toast/main.js');
const { default: Notifications } = await import('../mods/workstreams-notifications/main.js');
const KEY = 'workstreams.notifications';
const FILTER = 'workstreams.notifications.filter';
const DAY = 86400000;

function fixture() {
  delete globalThis[Symbol.for('workstreams.toast.session')];
  globalThis.window = { viewport_size: () => ({ width: 1200, height: 800 }) };
  const state = globalThis.__notificationsTest = {
    props: {}, shared: {}, commands: [], notifications: [], closed: [], overlays: [], every: [], zoom: 1, agents: [], panes: [], spaces: [], terminals: [], failOpen: true, window: { visible: true, active: true },
    layout: { id: 'panel', children: [{ id: 'panel-body', type: 'stack', active: 'notifications', children: [{ id: 'files' }, { id: 'notifications' }] }] },
  };
  const tasks = [];
  const cx = { notify() {}, stop_propagation() {}, timer: { every(ms, fn) { state.tick = fn; state.every.push({ ms, fn }); }, after(ms, fn) { const task = { ms, fn }; tasks.push(task); return task; } } };
  state.tasks = tasks;
  return { state, cx };
}
function toast(state, fields) {
  state.props = { overlay: 'toast-1', title: 'Agent needs you', body: 'Question', ...fields };
  const view = new Toast(); view.init({}, { timer: { after() {} } }); return view;
}
function hosted(state, cx, index) {
  const { id, spec } = state.overlays[index];
  state.props = { ...spec.props, overlay: id };
  const view = new Toast(); view.init({}, cx); return view;
}
// The queue worker's 250 ms timer; hosted toasts add their own 500 ms fit checks.
function queueTick(state) { state.every.filter(e => e.ms === 250).at(-1).fn(); }
function panel(state, cx) { state.props = { bare: true }; const view = new Notifications(); view.init({}, cx); return view; }
function find(node, id) {
  if (!node || typeof node !== 'object') return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) { const found = find(child, id); if (found) return found; }
  return null;
}
function text(node) {
  if (typeof node === 'string') return node;
  const parts = [];
  for (const child of node?.children ?? []) parts.push(text(child));
  return parts.join(' ');
}
function clickableHaveIds(node) {
  if (!node || typeof node !== 'object') return;
  if (node.handlers?.on_click || node.handlers?.on_item_click) assert.ok(node.id, 'clickable element has an id');
  for (const child of node.children ?? []) clickableHaveIds(child);
}

test('toast records once while retaining its rendering and click action', () => {
  const { state, cx } = fixture();
  const action = { name: 'agent.focus', args: { terminal: 't1' } };
  const view = toast(state, { action, level: 'warning', icon: 'icon.svg' });
  const root = view.render(cx);
  assert.match(text(root), /Agent needs you/); assert.match(text(root), /Question/);
  assert.deepEqual(state.shared[KEY].map(({ title, body, level, icon, action, read }) => ({ title, body, level, icon, action, read })),
    [{ title: 'Agent needs you', body: 'Question', level: 'warning', icon: 'icon.svg', action, read: false }]);
  assert.ok(state.shared[KEY][0].id);
  view.render(cx); assert.equal(state.shared[KEY].length, 1);
  clickableHaveIds(root); root.handlers.on_click();
  assert.deepEqual(state.commands, [{ name: 'agent.focus', args: { terminal: 't1' } }]);
  assert.deepEqual(state.closed, ['toast-1']);
});

test('agent notifications snapshot remote context and show it after the terminal disappears', () => {
  const { state, cx } = fixture();
  state.terminals = [{ address: 'ws/t15', name: 'π WORK: Pool fallback', labels: { 'workstreams.glance': '❓ Ready to merge?' } }];
  state.agents = [{ address: 'ws/t15', space: 'ws/s1', tab: 'ws/tab', status: 'blocked', title: 'Other' }];
  state.spaces = [{ id: 'ws/s1', name: 'Pooling: fallback', machine: 'ws', tabs: [{ id: 'ws/tab', name: 'Review' }] }];
  const view = toast(state, { title: 'oh-my-pi needs you', body: 'Pooling: fallback / Review', action: { name: 'agent.focus', args: { terminal: 'ws/t15' } } });
  assert.deepEqual(state.shared[KEY][0].details, { name: 'π Pool fallback', glance: '❓ Ready to merge?', status: 'blocked', workstream: 'Pooling: fallback', location: 'Pooling: fallback / Review', machine: 'ws' });
  state.terminals = []; state.agents = []; state.spaces = [];
  let root = view.render(cx);
  assert.match(text(root), /π Pool fallback needs you/);
  assert.match(text(root), /❓ Ready to merge\?/);
  assert.match(text(root), /Pooling: fallback · ws/);
  assert.doesNotMatch(text(root), /Pooling: fallback \/ Review/);
  const panelView = panel(state, cx); root = panelView.render(cx);
  const list = find(root, 'notifications-list'), row = list.renderRows({ start: 1, end: 2 })[0];
  assert.match(text(row), /π Pool fallback needs you/);
  assert.match(text(row), /❓ Ready to merge\?/);
  assert.match(text(row), /Pooling: fallback · ws/);
  assert.equal(row.id, `notification:${state.shared[KEY][0].id}`);
});

test('subagent notifications use their own name and their parent workstream', () => {
  const { state, cx } = fixture();
  state.terminals = [
    { address: 'remote/root', name: 'Parent' },
    { address: 'remote/child', parent: 'remote/root', name: 'π WORK: Child', status: 'blocked', labels: { 'workstreams.glance': 'Choose a direction' } },
  ];
  state.agents = [{ address: 'remote/root', space: 's1', tab: 'tab', status: 'working', title: 'Parent' }];
  state.spaces = [{ id: 's1', name: 'Child project', machine: 'remote', tabs: [{ id: 'tab' }] }];
  const view = toast(state, { title: 'oh-my-pi needs you', action: { name: 'agent.focus', args: { terminal: 'remote/child' } } });
  assert.deepEqual(state.shared[KEY][0].details, { name: 'π Child', glance: 'Choose a direction', status: 'blocked', workstream: 'Child project', location: null, machine: 'remote' });
  assert.match(text(view.render(cx)), /π Child needs you/);
  assert.match(text(view.render(cx)), /Child project · remote/);
});

test('local pane title and empty glance are recorded, while missing details keep the original message', () => {
  const { state, cx } = fixture();
  state.panes = [{ terminal: 't1', tab: 'tab', title: 'WORK: Local agent', status: 'done' }];
  state.spaces = [{ id: 's1', name: 'Local work', machine: null, tabs: [{ id: 'tab' }] }];
  const view = toast(state, { title: 'oh-my-pi finished', action: { name: 'agent.focus', args: { terminal: 't1' } } });
  assert.deepEqual(state.shared[KEY][0].details, { name: 'Local agent', glance: '', status: 'done', workstream: 'Local work', location: null, machine: null });
  assert.match(text(view.render(cx)), /Local agent finished/);
  const other = toast(state, { overlay: 'other', title: 'oh-my-pi finished', body: 'Original body', action: { name: 'agent.focus', args: { terminal: 'missing' } } });
  assert.equal(state.shared[KEY][1].details, null);
  assert.match(text(other.render(cx)), /oh-my-pi finished/);
  assert.match(text(other.render(cx)), /Original body/);
  const list = find(panel(state, cx).render(cx), 'notifications-list');
  const rendered = list.renderRows({ start: 1, end: 3 }).map(text).join(' ');
  assert.match(rendered, /oh-my-pi finished/); assert.match(rendered, /Original body/);
});

test('custom agent bodies and distinct glances both survive in toasts and history rows', () => {
  const { state, cx } = fixture();
  state.terminals = [{ address: 't1', name: 'Agent', labels: { 'workstreams.glance': 'Ready to merge?' } }];
  state.agents = [{ address: 't1', space: 's1', tab: 'tab', tab_name: 'Review', status: 'done' }];
  state.spaces = [{ id: 's1', name: 'Project', tabs: [{ id: 'tab', name: 'Review' }] }];
  const action = { name: 'agent.focus', args: { terminal: 't1' } };
  const view = toast(state, { title: 'Told Agent about #42', body: 'CI failed; 2 comments', action });
  assert.equal(state.shared[KEY][0].body, 'CI failed; 2 comments');
  assert.equal(state.shared[KEY][0].details.glance, 'Ready to merge?');
  assert.match(text(view.render(cx)), /CI failed; 2 comments/);
  assert.match(text(view.render(cx)), /Ready to merge\?/);
  let list = find(panel(state, cx).render(cx), 'notifications-list');
  let row = list.renderRows({ start: 1, end: 2 })[0];
  assert.match(text(row), /CI failed; 2 comments/); assert.match(text(row), /Ready to merge\?/);
  const same = toast(state, { overlay: 'same', title: 'Urgent', body: 'Ready to merge?', action });
  assert.equal(text(same.render(cx)).split('Ready to merge?').length - 1, 1);
  const slash = toast(state, { overlay: 'slash', title: 'Other', body: 'Project / custom message', action });
  assert.match(text(slash.render(cx)), /Project \/ custom message/);
  assert.match(text(slash.render(cx)), /Ready to merge\?/);
  list = find(panel(state, cx).render(cx), 'notifications-list');
  row = list.renderRows({ start: 1, end: 2 })[0];
  assert.match(text(row), /Project \/ custom message/); assert.match(text(row), /Ready to merge\?/);
});

test('handoff extends default and explicit timeouts and stacks hosted toasts', t => {
  t.mock.method(Date, 'now', () => 100000);
  const { state, cx } = fixture(); state.failOpen = false;
  toast(state, { overlay: 'o1', title: 'First' });
  toast(state, { overlay: 'o2', title: 'Second', level: 'warning' });
  toast(state, { overlay: 'o3', title: 'Third', timeout: 20000 });
  assert.equal(state.shared[KEY].length, 3);
  assert.deepEqual(state.closed, ['o1', 'o2', 'o3']);
  const [first, second, third] = state.overlays.map(o => o.spec);
  assert.deepEqual(first.at, { x: 844, y: 712 });
  assert.deepEqual(second.at, { x: 844, y: 632 });
  assert.deepEqual(third.at, { x: 844, y: 552 });
  assert.deepEqual([first.props.until, second.props.until, third.props.until], [115000, 118000, 130000]);
  assert.equal(first.mod, 'workstreams-toast'); assert.equal(first.kind, 'window'); assert.equal(first.frame, 'none');
  hosted(state, cx, 2);
  assert.equal(state.tasks[0].ms, 30000);
  assert.equal(state.shared[KEY].length, 3);
  state.tasks[0].fn();
  assert.equal(state.closed.at(-1), 'host-3');
  assert.deepEqual(state.shared['workstreams.toasts.open'].map(o => o.id), ['host-1', 'host-2']);
});

test('hosted toast clicks and right clicks close without removing history; failed handoff falls back', () => {
  const { state, cx } = fixture(); state.failOpen = false;
  toast(state, { overlay: 'o1', title: 'First', action: { name: 'agent.focus', args: { terminal: 't1' } } });
  let view = hosted(state, cx, 0), root = view.render(cx);
  root.handlers['on_mouse_down-right']({}, cx);
  assert.deepEqual(state.commands, []); assert.equal(state.closed.at(-1), 'host-1');
  assert.equal(state.shared[KEY].length, 1);
  toast(state, { overlay: 'o2', title: 'Second', action: { name: 'agent.focus', args: { terminal: 't2' } } });
  assert.equal(state.overlays[1].spec.at.y, 712);
  view = hosted(state, cx, 1); root = view.render(cx); root.handlers.on_click();
  assert.deepEqual(state.commands, [{ name: 'agent.focus', args: { terminal: 't2' } }]);
  assert.equal(state.closed.at(-1), 'host-2'); assert.equal(state.shared[KEY].length, 2);
  state.failOpen = true;
  const before = state.closed.length;
  const fallback = toast(state, { overlay: 'o3', title: 'Third' });
  assert.equal(state.closed.length, before);
  assert.match(text(fallback.render(cx)), /Third/);
});

test('overflow toasts queue in order and occupy released slots for their full lifetime', t => {
  let now = 100000; t.mock.method(Date, 'now', () => now);
  const { state, cx } = fixture(); state.failOpen = false;
  globalThis.window.viewport_size = () => ({ width: 1200, height: 184 });
  toast(state, { overlay: 'o1', title: 'One' });
  toast(state, { overlay: 'o2', title: 'Two' });
  toast(state, { overlay: 'o3', title: 'Three' });
  toast(state, { overlay: 'o4', title: 'Four', timeout: 1000 });
  assert.equal(state.shared[KEY].length, 4);
  assert.deepEqual(state.closed, ['o1', 'o2', 'o3', 'o4']);
  assert.deepEqual(state.shared['workstreams.toasts.queue'].map(item => item.props.title), ['Three', 'Four']);
  assert.equal(state.overlays.filter(o => o.spec.props.hosted).length, 2);
  assert.deepEqual(state.overlays.slice(0, 2).map(o => o.spec.at.y), [96, 16]);
  const worker = hosted(state, cx, 2);
  assert.equal(worker.render(cx).styles.size[0], 0);
  assert.equal(state.every[0].ms, 250);
  now += 9000;
  hosted(state, cx, 0).dismiss();
  assert.equal(state.overlays[3].spec.props.title, 'Three');
  assert.equal(state.overlays[3].spec.at.y, 96);
  assert.equal(state.overlays[3].spec.props.until, now + 15000);
  hosted(state, cx, 3);
  assert.deepEqual(state.shared['workstreams.toasts.queue'].map(item => item.props.title), ['Four']);
  hosted(state, cx, 1).dismiss();
  assert.equal(state.overlays[4].spec.props.title, 'Four');
  assert.equal(state.overlays[4].spec.at.y, 16);
  assert.equal(state.overlays[4].spec.props.until, now + 11000);
  hosted(state, cx, 4);
  assert.deepEqual(state.shared['workstreams.toasts.queue'], []);
  state.every[0].fn();
  assert.equal(state.closed.at(-1), state.overlays[2].id);
});

test('a queue with no available slots resumes after the window grows', () => {
  const { state, cx } = fixture(); state.failOpen = false;
  let height = 100; globalThis.window.viewport_size = () => ({ width: 1200, height });
  toast(state, { overlay: 'o1', title: 'Waiting' });
  assert.equal(state.shared[KEY].length, 1);
  assert.equal(state.overlays.filter(o => o.spec.props.hosted).length, 0);
  hosted(state, cx, 0);
  height = 184; state.every[0].fn();
  assert.equal(state.overlays[1].spec.props.title, 'Waiting');
  assert.equal(state.overlays[1].spec.at.y, 96);
  hosted(state, cx, 1);
  assert.deepEqual(state.shared['workstreams.toasts.queue'], []);
});

test('the queue survives a VM recovery and the reopened worker drains it', () => {
  const { state, cx } = fixture(); state.failOpen = false;
  let height = 100; globalThis.window.viewport_size = () => ({ width: 1200, height });
  toast(state, { overlay: 'o1', title: 'Waiting' });
  delete globalThis[Symbol.for('workstreams.toast.session')];
  hosted(state, cx, 0);
  assert.ok(!state.closed.includes(state.overlays[0].id));
  height = 184; state.every[0].fn();
  assert.equal(state.overlays[1].spec.props.title, 'Waiting');
  hosted(state, cx, 1);
  assert.deepEqual(state.shared['workstreams.toasts.queue'], []);
  assert.equal(state.shared[KEY].length, 1);
});

test('a removed queue worker is replaced while notifications are waiting', async () => {
  const { state, cx } = fixture(); state.failOpen = false;
  let height = 100; globalThis.window.viewport_size = () => ({ width: 1200, height });
  toast(state, { overlay: 'o1', title: 'Waiting' });
  const worker = hosted(state, cx, 0);
  await worker.close();
  assert.equal(state.overlays.length, 2);
  hosted(state, cx, 1);
  height = 184; state.every[1].fn();
  assert.equal(state.overlays[2].spec.props.title, 'Waiting');
  hosted(state, cx, 2);
  assert.deepEqual(state.shared['workstreams.toasts.queue'], []);
});

test('resizing requeues overflowing toasts in original order with their identity and remaining time', t => {
  let now = 100000; t.mock.method(Date, 'now', () => now);
  const { state, cx } = fixture(); state.failOpen = false;
  let height = 264; globalThis.window.viewport_size = () => ({ width: 1200, height });
  toast(state, { overlay: 'o1', title: 'One' });
  toast(state, { overlay: 'o2', title: 'Two' });
  toast(state, { overlay: 'o3', title: 'Three' });
  toast(state, { overlay: 'o4', title: 'Four' });
  const ids = state.shared[KEY].map(item => item.id);
  const first = hosted(state, cx, 0), second = hosted(state, cx, 1), third = hosted(state, cx, 2);
  hosted(state, cx, 3); // queue worker
  now += 3000; height = 184;
  state.props = { ...state.overlays[0].spec.props, overlay: state.overlays[0].id }; first.render(cx);
  const firstRequeue = state.tasks.at(-1);
  state.props = { ...state.overlays[1].spec.props, overlay: state.overlays[1].id }; const tasksBefore = state.tasks.length; second.render(cx);
  assert.equal(state.tasks.length, tasksBefore, 'a toast that still fits stays in place');
  state.props = { ...state.overlays[2].spec.props, overlay: state.overlays[2].id }; third.render(cx);
  const thirdRequeue = state.tasks.at(-1);
  assert.equal(firstRequeue.ms, 0); assert.equal(thirdRequeue.ms, 0);
  thirdRequeue.fn();
  state.props = { ...state.overlays[0].spec.props, overlay: state.overlays[0].id }; firstRequeue.fn();
  let queue = state.shared['workstreams.toasts.queue'];
  assert.deepEqual(queue.map(item => item.props.title), ['One', 'Three', 'Four']);
  assert.deepEqual(queue.map(item => item.id), [ids[0], ids[2], ids[3]]);
  assert.deepEqual(queue.slice(0, 2).map(item => item.remaining), [12000, 12000]);
  assert.ok(!state.closed.includes(state.overlays[1].id));
  state.every[0].fn();
  assert.equal(state.overlays.length, 4, 'the surviving toast blocks an overlapping new placement');
  state.props = { ...state.overlays[1].spec.props, overlay: state.overlays[1].id }; second.dismiss();
  assert.deepEqual(state.overlays.slice(4).map(o => o.spec.props.title), ['One', 'Three']);
  assert.deepEqual(state.overlays.slice(4).map(o => o.spec.at.y), [96, 16]);
  assert.deepEqual(state.overlays.slice(4).map(o => o.spec.props.until), [now + 12000, now + 12000]);
  assert.deepEqual(state.shared['workstreams.toasts.queue'].map(item => item.id), [ids[0], ids[2], ids[3]], 'opening requests do not dequeue before their views start');
  hosted(state, cx, 4); hosted(state, cx, 5);
  queue = state.shared['workstreams.toasts.queue'];
  assert.deepEqual(queue.map(item => item.id), [ids[3]]);
  assert.equal(state.shared[KEY].length, 4);
});

test('a zoom or width change requeues a toast that no longer fits', () => {
  const { state, cx } = fixture(); state.failOpen = false;
  let width = 1200; globalThis.window.viewport_size = () => ({ width, height: 800 });
  toast(state, { overlay: 'o1', title: 'One' });
  const view = hosted(state, cx, 0), originalId = state.shared[KEY][0].id;
  width = 300; view.render(cx);
  assert.equal(state.tasks.at(-1).ms, 0); state.tasks.at(-1).fn();
  assert.equal(state.shared['workstreams.toasts.queue'][0].id, originalId);
  hosted(state, cx, 1); width = 1200; state.zoom = 2; queueTick(state);
  assert.equal(state.overlays[2].spec.props.item.id, originalId);
  assert.deepEqual(state.overlays[2].spec.at, { x: 488, y: 624 });
  hosted(state, cx, 2);
  assert.deepEqual(state.shared['workstreams.toasts.queue'], []);
});

test('a pure resize requeues an overflowing toast from its own timer, without a render', () => {
  const { state, cx } = fixture(); state.failOpen = false;
  let height = 800; globalThis.window.viewport_size = () => ({ width: 1200, height });
  toast(state, { overlay: 'o1', title: 'One' });
  hosted(state, cx, 0);
  const fit = state.every.find(e => e.ms === 500);
  assert.ok(fit, 'a hosted toast checks its fit on a timer');
  fit.fn();
  assert.deepEqual(state.shared['workstreams.toasts.queue'] ?? [], [], 'a toast that fits stays');
  height = 40; fit.fn();
  assert.equal(state.closed.at(-1), state.overlays[0].id);
  assert.equal(state.shared['workstreams.toasts.queue'][0].id, state.shared[KEY][0].id);
  fit.fn();
  assert.equal(state.shared['workstreams.toasts.queue'].length, 1, 'requeued once, not every tick');
});

test('teardown never drains queued notifications and an unacknowledged open survives recovery', async () => {
  const { state, cx } = fixture(); state.failOpen = false;
  globalThis.window.viewport_size = () => ({ width: 1200, height: 184 });
  toast(state, { overlay: 'o1', title: 'One' });
  toast(state, { overlay: 'o2', title: 'Two' });
  toast(state, { overlay: 'o3', title: 'Waiting' });
  const waitingId = state.shared[KEY][2].id;
  const old = hosted(state, cx, 0);
  await old.close();
  assert.equal(state.overlays.length, 3, 'close during teardown does not open a queued toast');
  assert.equal(state.shared['workstreams.toasts.queue'][0].id, waitingId);
  delete globalThis[Symbol.for('workstreams.toast.session')];
  hosted(state, cx, 2); queueTick(state);
  assert.equal(state.overlays[3].spec.props.item.id, waitingId);
  assert.equal(state.shared['workstreams.toasts.queue'][0].id, waitingId, 'opening is not an acknowledgement');
  delete globalThis[Symbol.for('workstreams.toast.session')];
  hosted(state, cx, 3);
  assert.equal(state.closed.at(-1), state.overlays[3].id);
  hosted(state, cx, 2); queueTick(state);
  assert.equal(state.overlays[4].spec.props.item.id, waitingId);
  hosted(state, cx, 4);
  assert.deepEqual(state.shared['workstreams.toasts.queue'], []);
});

test('expired and orphaned hosted copies close after recovery rather than occupying untracked slots', t => {
  let now = 100000; t.mock.method(Date, 'now', () => now);
  const { state, cx } = fixture(); state.failOpen = false;
  toast(state, { overlay: 'o1', title: 'One' });
  now += 16000;
  hosted(state, cx, 0);
  assert.equal(state.closed.at(-1), 'host-1');
  assert.deepEqual(state.shared['workstreams.toasts.open'], []);
  toast(state, { overlay: 'o2', title: 'Two' });
  delete globalThis[Symbol.for('workstreams.toast.session')];
  hosted(state, cx, 1);
  assert.equal(state.closed.at(-1), 'host-2');
  assert.deepEqual(state.shared['workstreams.toasts.open'], []);
  toast(state, { overlay: 'o3', title: 'Three' });
  state.shared['workstreams.toasts.open'] = [];
  hosted(state, cx, 2);
  assert.equal(state.closed.at(-1), 'host-3');
});

test('identical titles and bodies within five seconds are deduplicated', () => {
  const { state } = fixture(), original = Date.now; let now = 2000000000000; Date.now = () => now;
  try {
    toast(state, {}); now += 5000; toast(state, { overlay: 'toast-2' });
    assert.equal(state.shared[KEY].length, 1);
    now++; toast(state, { overlay: 'toast-3' }); toast(state, { overlay: 'toast-4', body: 'Different' });
    assert.deepEqual(state.shared[KEY].map(n => n.body), ['Question', 'Question', 'Different']);
  } finally { Date.now = original; }
});

test('a recycled overlay id after restart records a new notification', t => {
  t.mock.method(Date, 'now', () => 2000000000000);
  let random = 0;
  t.mock.method(Math, 'random', () => ++random / 10);
  const { state } = fixture();
  toast(state, { overlay: 'o1', title: 'Earlier' });
  const previous = state.shared[KEY][0].id;
  delete globalThis[Symbol.for('workstreams.toast.session')];
  toast(state, { overlay: 'o1', title: 'New' });
  assert.deepEqual(state.shared[KEY].map(n => n.title), ['Earlier', 'New']);
  assert.notEqual(state.shared[KEY][1].id, previous);
});

test('reinitializing one overlay does not record it twice later in the session', t => {
  let now = 2000000000000;
  t.mock.method(Date, 'now', () => now);
  const { state } = fixture();
  toast(state, { overlay: 'o1' });
  now += 6000;
  toast(state, { overlay: 'o1' });
  assert.equal(state.shared[KEY].length, 1);
});

test('toast body preserves multiline content and offers the full text in a tooltip', () => {
  const { state, cx } = fixture(), body = 'First line\nSecond line\nThird line';
  const root = toast(state, { body }).render(cx);
  function bodyNode(node) {
    if (!node || typeof node !== 'object') return null;
    if (node.styles?.tooltip?.[0] === body) return node;
    for (const child of node.children ?? []) { const found = bodyNode(child); if (found) return found; }
    return null;
  }
  const node = bodyNode(root);
  assert.ok(node); assert.equal(text(node), body);
  assert.deepEqual(node.styles.max_h, [32]);
  assert.ok(node.styles.whitespace_normal); assert.ok(node.styles.overflow_hidden);
});

test('back-to-back toast initializations retain both notifications', async () => {
  const { state } = fixture();
  await Promise.all([
    Promise.resolve().then(() => toast(state, { overlay: 'o1', title: 'First' })),
    Promise.resolve().then(() => toast(state, { overlay: 'o2', title: 'Second' })),
  ]);
  assert.deepEqual(state.shared[KEY].map(n => n.title), ['First', 'Second']);
  assert.notEqual(state.shared[KEY][0].id, state.shared[KEY][1].id);
});

test('history keeps the newest 1000 entries regardless of age', () => {
  const { state } = fixture(), now = Date.now();
  state.shared[KEY] = Array.from({ length: 1000 }, (_, i) => ({ id: String(i), at: now - 30 * DAY + i, title: String(i), read: false }));
  toast(state, { overlay: 'new', title: 'new' });
  assert.equal(state.shared[KEY].length, 1000);
  assert.equal(state.shared[KEY][0].id, '1'); assert.equal(state.shared[KEY].at(-1).title, 'new');
  assert.ok(state.shared[KEY][0].at < now - 14 * DAY);
});

test('opening the panel marks only visible items read and clicking runs their action', t => {
  t.mock.method(Date, 'now', () => new Date(2026, 2, 3, 12).getTime());
  const { state, cx } = fixture(), now = Date.now();
  state.shared[KEY] = [
    { id: 'old', at: now - DAY, title: 'Old', body: '', level: 'info', read: false },
    { id: 'new', at: now, title: 'New', body: 'Message', level: 'error', read: false, action: { name: 'agent.focus', args: { terminal: 't7' } } },
  ];
  const view = panel(state, cx), root = view.render(cx), list = find(root, 'notifications-list');
  assert.equal(list.key(0), `day:${new Date(now).getFullYear()}-${String(new Date(now).getMonth()+1).padStart(2,'0')}-${String(new Date(now).getDate()).padStart(2,'0')}`);
  const rendered = list.renderRows({ start: 0, end: list.count });
  assert.match(text(rendered[0]), /Today/); assert.match(text(rendered[2]), /Yesterday/);
  assert.match(text(rendered[1]), /New/); assert.match(text(rendered[1]), /Message/);
  clickableHaveIds(root); rendered.forEach(clickableHaveIds);
  view.scroll.height = 102; state.tick(cx);
  assert.equal(state.shared[KEY].find(n => n.id === 'new').read, true);
  assert.equal(state.shared[KEY].find(n => n.id === 'old').read, false);
  state.shared[KEY].find(n => n.id === 'new').read = false;
  list.handlers.on_item_click('notification:new', cx);
  assert.equal(state.shared[KEY].find(n => n.id === 'new').read, true);
  assert.deepEqual(state.commands, [{ name: 'agent.focus', args: { terminal: 't7' } }]);
  view.scroll.y = 102; view.scroll.height = 102; state.tick(cx);
  assert.equal(state.shared[KEY].find(n => n.id === 'old').read, true);
});

test('notifications stay unread while their panel or an ancestor is hidden', () => {
  const { state, cx } = fixture(), now = Date.now();
  state.shared[KEY] = [{ id: '1', at: now, title: 'One', read: false }];
  const view = panel(state, cx);
  view.scroll.height = 200;
  state.layout = { id: 'outer', hidden: true, children: [state.layout] };
  state.tick(cx);
  assert.equal(state.shared[KEY][0].read, false);
  state.layout.hidden = false;
  state.window.active = false;
  state.tick(cx);
  assert.equal(state.shared[KEY][0].read, false);
  state.window.active = true;
  state.tick(cx);
  assert.equal(state.shared[KEY][0].read, true);
});

test('hidden active stack children do not acknowledge invisible notifications', () => {
  const { state, cx } = fixture(), now = Date.now();
  state.shared[KEY] = [{ id: '1', at: now, title: 'One', read: false }];
  const view = panel(state, cx), body = state.layout.children[0];
  view.scroll.height = 200;
  body.children[1].hidden = true;
  state.tick(cx);
  assert.equal(state.shared[KEY][0].read, false);
  body.children[1].hidden = false;
  body.children[0].hidden = true;
  body.active = 'files';
  state.tick(cx);
  assert.equal(state.shared[KEY][0].read, true);
});

test('mark all read remains available without history dismissal controls', () => {
  const { state, cx } = fixture(), now = Date.now();
  state.shared[KEY] = [{ id: '1', at: now, title: 'One', read: false }, { id: '2', at: now, title: 'Two', read: false }];
  const view = panel(state, cx), root = view.render(cx), list = find(root, 'notifications-list');
  assert.equal(find(root, 'notifications-clear'), null);
  assert.equal(find(root, 'notifications-confirm-clear'), null);
  assert.equal(list.handlers.on_item_secondary_click, undefined);
  find(root, 'notifications-mark-all').handlers.on_click(null, cx);
  assert.ok(state.shared[KEY].every(n => n.read));
  assert.equal(state.shared[KEY].length, 2);
});

test('a thousand notifications build only the requested virtual rows and reuse day grouping', t => {
  t.mock.method(Date, 'now', () => new Date(2026, 2, 3, 12).getTime());
  const original = Date.prototype.getFullYear; let grouped = 0;
  t.mock.method(Date.prototype, 'getFullYear', function () { grouped++; return original.call(this); });
  const { state, cx } = fixture(), now = Date.now();
  state.shared[KEY] = Array.from({ length: 1000 }, (_, i) => ({ id: String(i), at: now - i, title: `Item ${i}`, body: 'Body', read: false }));
  const view = panel(state, cx), root = view.render(cx), list = find(root, 'notifications-list');
  assert.equal(list.count, 1001);
  const firstGrouping = grouped;
  assert.equal(firstGrouping, 1000);
  view.render(cx);
  assert.equal(grouped, firstGrouping);
  const visible = list.renderRows({ start: 1, end: 7 });
  assert.equal(visible.length, 6);
  assert.ok(visible.every(row => row.id.startsWith('notification:')));
  assert.match(text(visible[0]), /Item 0/);
});

test('notification filter defaults to All and persists between panel instances', () => {
  const { state, cx } = fixture();
  const view = panel(state, cx), root = view.render(cx);
  assert.equal(find(root, 'notifications-filter-all').styles.bg[0], 'selected');
  assert.equal(text(find(root, 'notifications-filter-unread')), 'Unread 0');
  clickableHaveIds(root);
  find(root, 'notifications-filter-unread').handlers.on_click(null, cx);
  assert.equal(state.shared[FILTER], 'unread');
  const reopened = panel(state, cx).render(cx);
  assert.equal(find(reopened, 'notifications-filter-unread').styles.bg[0], 'selected');
  find(reopened, 'notifications-filter-all').handlers.on_click(null, cx);
  assert.equal(state.shared[FILTER], 'all');
});

test('Unread filters before grouping and shows the current unread count', t => {
  t.mock.method(Date, 'now', () => new Date(2026, 2, 3, 12).getTime());
  const { state, cx } = fixture(), now = Date.now();
  state.shared[FILTER] = 'unread';
  state.shared[KEY] = [
    { id: 'old-unread', at: now - DAY, title: 'Yesterday unread', read: false },
    { id: 'old-read', at: now - DAY, title: 'Yesterday read', read: true },
    { id: 'new-read', at: now, title: 'Today read', read: true },
    { id: 'new-unread', at: now, title: 'Today unread', read: false },
  ];
  const view = panel(state, cx), root = view.render(cx), list = find(root, 'notifications-list');
  assert.equal(text(find(root, 'notifications-filter-unread')), 'Unread 2');
  assert.equal(list.count, 4);
  const rendered = list.renderRows({ start: 0, end: list.count });
  assert.match(text(rendered[0]), /Today/);
  assert.match(text(rendered[1]), /Today unread/);
  assert.match(text(rendered[2]), /Yesterday/);
  assert.match(text(rendered[3]), /Yesterday unread/);
  assert.deepEqual(rendered.filter(row => row.id.startsWith('notification:')).map(row => row.id), ['notification:new-unread', 'notification:old-unread']);
  rendered.forEach(clickableHaveIds);
});

test('Unread empty state links back to all notifications', () => {
  const { state, cx } = fixture();
  state.shared[FILTER] = 'unread';
  state.shared[KEY] = [{ id: 'read', at: Date.now(), title: 'Already read', read: true }];
  const view = panel(state, cx), root = view.render(cx), link = find(root, 'notifications-show-all');
  assert.match(text(root), /No unread notifications/);
  assert.equal(text(link), 'Show all');
  assert.equal(find(root, 'notifications-list'), null);
  clickableHaveIds(root);
  link.handlers.on_click(null, cx);
  assert.equal(state.shared[FILTER], 'all');
  assert.equal(find(view.render(cx), 'notifications-list').key(1), 'notification:read');
});

test('seen and clicked unread rows remain until the filter changes', () => {
  const { state, cx } = fixture(), now = Date.now();
  state.shared[FILTER] = 'unread';
  state.shared[KEY] = [
    { id: 'older', at: now - DAY, title: 'Older', read: false, action: { name: 'agent.focus', args: { terminal: 't7' } } },
    { id: 'newer', at: now, title: 'Newer', read: false },
  ];
  const view = panel(state, cx), list = find(view.render(cx), 'notifications-list');
  view.scroll.height = 102;
  state.tick(cx);
  assert.equal(state.shared[KEY][1].read, true);
  let root = view.render(cx);
  assert.equal(find(root, 'notifications-list').count, 4);
  assert.equal(text(find(root, 'notifications-filter-unread')), 'Unread 1');
  list.handlers.on_item_click('notification:older', cx);
  assert.equal(state.shared[KEY][0].read, true);
  assert.deepEqual(state.commands, [{ name: 'agent.focus', args: { terminal: 't7' } }]);
  root = view.render(cx);
  assert.equal(find(root, 'notifications-list').count, 4);
  assert.equal(text(find(root, 'notifications-filter-unread')), 'Unread 0');
  find(root, 'notifications-filter-all').handlers.on_click(null, cx);
  find(view.render(cx), 'notifications-filter-unread').handlers.on_click(null, cx);
  assert.match(text(view.render(cx)), /No unread notifications/);
});

test('hiding and showing the panel refreshes Unread, but losing focus does not', () => {
  const { state, cx } = fixture();
  state.shared[FILTER] = 'unread';
  state.shared[KEY] = [{ id: '1', at: Date.now(), title: 'One', read: false }];
  const view = panel(state, cx);
  view.render(cx); view.scroll.height = 102; state.tick(cx);
  state.window.active = false; state.tick(cx);
  state.window.active = true; state.tick(cx);
  assert.ok(find(view.render(cx), 'notifications-list'));
  state.layout.children[0].active = 'files';
  state.tick(cx);
  state.layout.children[0].active = 'notifications';
  state.tick(cx);
  assert.match(text(view.render(cx)), /No unread notifications/);
});

test('new notifications refresh retained rows even when the history is full', () => {
  const { state, cx } = fixture(), now = Date.now();
  state.shared[FILTER] = 'unread';
  state.shared[KEY] = Array.from({ length: 1000 }, (_, i) => ({ id: String(i), at: now - i, title: `Item ${i}`, read: i !== 1 }));
  const view = panel(state, cx);
  view.render(cx); view.scroll.height = 102; state.tick(cx);
  assert.equal(find(view.render(cx), 'notifications-list').key(1), 'notification:1');
  state.shared[KEY] = [...state.shared[KEY].slice(1), { id: 'new', at: now + 1, title: 'New', read: false }];
  const root = view.render(cx), list = find(root, 'notifications-list');
  assert.equal(list.count, 2);
  assert.equal(list.key(1), 'notification:new');
  assert.equal(text(find(root, 'notifications-filter-unread')), 'Unread 1');
});

test('Mark all read keeps even offscreen unread rows until refresh', () => {
  const { state, cx } = fixture(), now = Date.now();
  state.shared[FILTER] = 'unread';
  state.shared[KEY] = [
    { id: '1', at: now - DAY, title: 'One', read: false },
    { id: '2', at: now, title: 'Two', read: false },
    { id: '3', at: now, title: 'Already read', read: true },
  ];
  const view = panel(state, cx), root = view.render(cx);
  find(root, 'notifications-mark-all').handlers.on_click(null, cx);
  assert.ok(state.shared[KEY].every(n => n.read));
  const after = view.render(cx), list = find(after, 'notifications-list');
  assert.equal(list.count, 4);
  assert.equal(text(find(after, 'notifications-filter-unread')), 'Unread 0');
  assert.deepEqual([list.key(1), list.key(3)], ['notification:2', 'notification:1']);
  state.window.visible = false; state.tick(cx);
  state.window.visible = true; state.tick(cx);
  assert.match(text(view.render(cx)), /No unread notifications/);
});

test('an unread row marked read by another view stays until this view refreshes', () => {
  const { state, cx } = fixture();
  state.shared[FILTER] = 'unread';
  state.shared[KEY] = [{ id: '1', at: Date.now(), title: 'One', read: false }];
  const view = panel(state, cx);
  view.render(cx);
  state.shared[KEY] = [{ ...state.shared[KEY][0], read: true }];
  assert.equal(find(view.render(cx), 'notifications-list').key(1), 'notification:1');
  state.layout.hidden = true; state.tick(cx);
  state.layout.hidden = false; state.tick(cx);
  assert.match(text(view.render(cx)), /No unread notifications/);
});

test('reads made while the panel is hidden do not carry into the next showing', () => {
  const { state, cx } = fixture();
  state.shared[FILTER] = 'unread';
  state.shared[KEY] = [{ id: '1', at: Date.now(), title: 'One', read: false }];
  const view = panel(state, cx);
  view.render(cx);
  state.layout.children[0].active = 'files';
  view.render(cx);
  state.shared[KEY] = [{ ...state.shared[KEY][0], read: true }];
  state.layout.children[0].active = 'notifications';
  assert.match(text(view.render(cx)), /No unread notifications/);
});

test('Unread groups its filtered history once and reuses it on renders', t => {
  t.mock.method(Date, 'now', () => new Date(2026, 2, 3, 12).getTime());
  const original = Date.prototype.getFullYear; let grouped = 0;
  t.mock.method(Date.prototype, 'getFullYear', function () { grouped++; return original.call(this); });
  const { state, cx } = fixture(), now = Date.now();
  state.shared[FILTER] = 'unread';
  state.shared[KEY] = Array.from({ length: 1000 }, (_, i) => ({ id: String(i), at: now - i, title: `Item ${i}`, read: i % 2 === 0 }));
  const view = panel(state, cx), list = find(view.render(cx), 'notifications-list');
  assert.equal(list.count, 501);
  assert.equal(grouped, 500);
  view.render(cx);
  assert.equal(grouped, 500);
  assert.equal(list.renderRows({ start: 1, end: 7 }).length, 6);
});

test('PR toast and history resolve renamed or reopened spaces when clicked and never create replacements', () => {
  const { state, cx } = fixture();
  const action = { name: 'workstreams.open-pr-target', args: { id: 'old', name: 'P: task', machine: null } };
  state.spaces = [{ id: 'old', name: 'P: renamed', machine: null }];
  const view = toast(state, { action });
  view.render(cx).handlers.on_click();
  assert.deepEqual(state.commands.pop(), { name: 'space.select', args: { id: 'old' } });
  state.spaces = [{ id: 'new', name: 'P: task', machine: null }];
  const history = panel(state, cx);
  history.select(`notification:${state.shared[KEY][0].id}`);
  assert.deepEqual(state.commands.pop(), { name: 'space.select', args: { id: 'new' } });
  state.spaces = [];
  history.select(`notification:${state.shared[KEY][0].id}`);
  assert.equal(state.commands.length, 0);
  assert.match(state.notifications.at(-1).title, /no longer available/);
  state.props = { overlay: 'toast-1', action };
  const count = state.notifications.length;
  view.render(cx).handlers.on_click();
  assert.equal(state.commands.length, 0);
  assert.equal(state.notifications.length, count + 1);
  assert.match(state.notifications.at(-1).title, /no longer available/);
});
