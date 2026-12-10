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
    export const closeOverlay = id => s().closed.push(id);
    export const theme = () => ({ blocked: 'pink', working: 'orange', done: 'green', accent: 'blue', muted: 'muted', dim: 'dim', background: 'background', foreground: 'foreground', hover: 'hover', popover: 'popover' });
    export const layout = () => s().layout, window = () => s().window;
  `,
};
registerHooks({ resolve(specifier, context, next) {
  if (modules[specifier]) return { url: `data:text/javascript,${encodeURIComponent(modules[specifier])}`, shortCircuit: true };
  return next(specifier, context);
} });
const { default: Toast } = await import('../mods/workstreams-toast/main.js');
const { default: Notifications } = await import('../mods/workstreams-notifications/main.js');
const KEY = 'workstreams.notifications';
const DAY = 86400000;

function fixture() {
  delete globalThis[Symbol.for('workstreams.toast.session')];
  const state = globalThis.__notificationsTest = {
    props: {}, shared: {}, commands: [], closed: [], window: { visible: true, active: true },
    layout: { id: 'panel', children: [{ id: 'panel-body', type: 'stack', active: 'notifications', children: [{ id: 'files' }, { id: 'notifications' }] }] },
  };
  const cx = { notify() {}, timer: { every(_ms, fn) { state.tick = fn; } } };
  return { state, cx };
}
function toast(state, fields) {
  state.props = { overlay: 'toast-1', title: 'Agent needs you', body: 'Question', ...fields };
  const view = new Toast(); view.init(); return view;
}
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

test('history removes entries older than fourteen days and retains the newest 300', () => {
  const { state } = fixture(), now = Date.now();
  state.shared[KEY] = [{ id: 'old', at: now - 14 * DAY - 1, title: 'old', read: false },
    ...Array.from({ length: 300 }, (_, i) => ({ id: String(i), at: now - 1000 + i, title: String(i), read: false }))];
  toast(state, { overlay: 'new', title: 'new' });
  assert.equal(state.shared[KEY].length, 300);
  assert.equal(state.shared[KEY][0].id, '1'); assert.equal(state.shared[KEY].at(-1).title, 'new');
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

test('mark all read and clear require explicit confirmation with cancel', () => {
  const { state, cx } = fixture(), now = Date.now();
  state.shared[KEY] = [{ id: '1', at: now, title: 'One', read: false }, { id: '2', at: now, title: 'Two', read: false }];
  const view = panel(state, cx); let root = view.render(cx);
  find(root, 'notifications-mark-all').handlers.on_click(null, cx);
  assert.ok(state.shared[KEY].every(n => n.read));
  find(root, 'notifications-clear').handlers.on_click(null, cx);
  root = view.render(cx); assert.ok(find(root, 'notifications-confirm-clear')); assert.ok(find(root, 'notifications-cancel'));
  find(root, 'notifications-cancel').handlers.on_click(null, cx); assert.equal(state.shared[KEY].length, 2);
  root = view.render(cx); find(root, 'notifications-clear').handlers.on_click(null, cx);
  root = view.render(cx); clickableHaveIds(root); find(root, 'notifications-confirm-clear').handlers.on_click(null, cx);
  assert.deepEqual(state.shared[KEY], []); assert.match(text(view.render(cx)), /No notifications/);
});
