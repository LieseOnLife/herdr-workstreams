import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { ackToken } from '../mods/workstreams/glance.js';
import { menuItems } from '../mods/workstreams-menu/items.js';

const modules = {
  'gpui-kit': `
    export class View {}
    function element() {
      const target = { children: [], handlers: {} };
      const proxy = new Proxy(target, { get(object, key) {
        if (key === 'children') return new Proxy(children => { object.children.push(...children); return proxy; }, { get(_fn, property) { return object.children[property]; } });
        if (key in object) return object[key];
        if (key === 'child') return child => { object.children.push(child); return proxy; };
        if (key === 'when') return (condition, apply) => { if (condition) apply(proxy); return proxy; };
        if (String(key).startsWith('on_')) return handler => { object.handlers[key] = handler; return proxy; };
        return (...args) => { if (key === 'id') object.id = args[0]; return proxy; };
      } });
      return proxy;
    }
    export const div = element, svg = element;
  `,
  'gpui-base': `import { div } from 'gpui-kit'; export const v_flex = div, h_flex = div;`,
  herdr: `
    const state = () => globalThis.__menuTest;
    export const agents = () => state().agents, terminals = () => state().terminals, panes = () => state().panes;
    export const props = () => state().props, shared = key => state().shared[key], setShared = (key, value) => { state().shared[key] = value; };
    export const run = (name, args) => state().commands.push({ name, args }), closeOverlay = () => {}, openOverlay = () => {};
    export const theme = () => ({}), keys = () => [], spaces = () => [], exec = async () => ({});
  `,
};
registerHooks({ resolve(specifier, context, next) {
  if (modules[specifier]) return { url: `data:text/javascript,${encodeURIComponent(modules[specifier])}`, shortCircuit: true };
  return next(specifier, context);
} });
const { default: Menu } = await import('../mods/workstreams-menu/main.js');

const cx = { focus_handle: () => ({ focus() {} }), notify() {} };
function find(node, id) {
  if (!node || typeof node !== 'object') return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) { const found = find(child, id); if (found) return found; }
  return null;
}

test('terminal Mark done is offered for an ask and enqueues its address', () => {
  const agent = { address: 't', status: 'done', since: 12 }, terminal = { address: 't', state: 'live', labels: { 'workstreams.glance': '❓ Proceed?' } };
  const state = globalThis.__menuTest = { agents: [agent], terminals: [terminal], panes: [{ pane: 'p' }], props: { tab: 'pane', target: { pane: 'p', terminal: 't' }, overlay: 'overlay' }, shared: {}, commands: [] };
  const items = () => menuItems(state.props, null, state.terminals, state.panes, state.agents, state.shared['workstreams.acks']);
  const index = items().findIndex(item => item[1] === 'workstreams.mark-done');
  assert.ok(index >= 0);
  const menu = new Menu(); menu.init({}, cx);
  find(menu.render(cx), `mi-${index}`).handlers.on_click({}, cx);
  assert.deepEqual(state.shared['workstreams.markDone'], [{ address: 't', token: ackToken(agent, terminal) }]);
  assert.deepEqual(state.commands, [{ name: 'workstreams.mark-done', args: undefined }]);
  state.shared['workstreams.acks'] = { t: { kind: 'checked', token: ackToken(agent, terminal) } };
  assert.ok(items().some(item => item[1] === 'workstreams.mark-done'));
  state.shared['workstreams.acks'].t.kind = 'done';
  assert.equal(items().some(item => item[1] === 'workstreams.mark-done'), false);
  agent.since++;
  assert.ok(items().some(item => item[1] === 'workstreams.mark-done'));
  agent.status = 'working';
  assert.equal(items().some(item => item[1] === 'workstreams.mark-done'), false);
});

test('terminal Copy Herdr link copies the agent link, and a plain shell has none', () => {
  const agent = { address: 'ws/t19', status: 'working', title: 'agent' }, terminal = { address: 'ws/t19', state: 'live', name: 'π HERDR: Review #415', labels: {} };
  const state = globalThis.__menuTest = { agents: [agent], terminals: [terminal], panes: [{ pane: 'p' }], props: { tab: 'pane', target: { pane: 'p', terminal: 'ws/t19' }, overlay: 'overlay' }, shared: {}, commands: [] };
  const menu = new Menu(); menu.init({}, cx);
  const index = menu.list.findIndex(item => item[1] === 'workstreams.copy-link');
  assert.ok(index >= 0);
  let copied;
  find(menu.render(cx), `mi-${index}`).handlers.on_click({}, { ...cx, write_to_clipboard(text) { copied = text; } });
  assert.equal(copied, '[π Review #415 (ws/t19)](herdr://agent/ws/t19)');
  assert.deepEqual(state.commands, []);
  state.agents = [];
  assert.equal(menuItems(state.props, null, state.terminals, state.panes, state.agents).some(item => item[1] === 'workstreams.copy-link'), false);
});

test('a rendered terminal action keeps its original target and ask when the agent changes', () => {
  for (const change of ['new ask', 'working']) {
    const agent = { address: 't', status: 'blocked', since: 1 }, terminal = { address: 't', state: 'live', labels: { 'workstreams.glance': '❓ First?' } };
    const state = globalThis.__menuTest = { agents: [agent], terminals: [terminal], panes: [{ pane: 'p' }], props: { tab: 'pane', target: { pane: 'p', terminal: 't' }, overlay: 'overlay' }, shared: {}, commands: [] };
    const token = ackToken(agent, terminal), menu = new Menu();
    menu.init({}, cx);
    const index = menu.list.findIndex(item => item[1] === 'workstreams.mark-done');
    const row = find(menu.render(cx), `mi-${index}`);
    if (change === 'new ask') { agent.since++; terminal.labels['workstreams.glance'] = '❓ Second?'; }
    else agent.status = 'working';
    // Rerender before clicking the old row: it must not shift to another action.
    assert.equal(find(menu.render(cx), `mi-${index}`).children[1].children[0], 'Mark done');
    row.handlers.on_click({}, cx);
    assert.deepEqual(state.commands, [{ name: 'workstreams.mark-done', args: undefined }]);
    assert.deepEqual(state.shared['workstreams.markDone'], [{ address: 't', token }]);
  }
});
