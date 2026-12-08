import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { ackToken } from '../mods/workstreams/glance.js';

const modules = {
  'gpui-kit': `
    export class View {}
    function element() {
      const target = { children: [], styles: {} };
      const proxy = new Proxy(target, { get(object, key) {
        if (key === 'children') return new Proxy(children => { object.children.push(...children); return proxy; }, { get(_fn, property) { return object.children[property]; } });
        if (key in object) return object[key];
        if (key === 'child') return child => { object.children.push(child); return proxy; };
        if (key === 'when') return (condition, apply) => { if (condition) apply(proxy); return proxy; };
        return (...args) => { if (key === 'id') object.id = args[0]; else object.styles[key] = args; return proxy; };
      } });
      return proxy;
    }
    export const div = element, svg = element, image = element;
  `,
  'gpui-base': `
    import { div } from 'gpui-kit';
    export const h_flex = div, Button = { new: div }, Scrollbar = { horizontal: div }, ScrollHandle = { new: () => ({ scroll_to_item() {} }) };
  `,
  herdr: `
    const state = () => globalThis.__tabsTest;
    export const agents = () => state().agents, spaces = () => state().spaces, panes = () => state().panes, terminals = () => state().terminals;
    export const shared = key => state().shared[key], setShared = (key, value) => { state().shared[key] = value; };
    export const checking = () => false, layout = () => null, layoutOptions = () => ({}), settings = () => ({ zoom: 1 }), window = () => ({});
    export const run = () => {}, openOverlay = () => {}, theme = () => ({ blocked: 'pink', done: 'green', working: 'blue', ansi6: 'calm', muted: 'muted' });
  `,
};
registerHooks({ resolve(specifier, context, next) {
  if (modules[specifier]) return { url: `data:text/javascript,${encodeURIComponent(modules[specifier])}`, shortCircuit: true };
  return next(specifier, context);
} });
const { default: Tabs } = await import('../mods/workstreams-tabs/main.js');

function find(node, id) {
  if (!node || typeof node !== 'object') return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) { const found = find(child, id); if (found) return found; }
  return null;
}
function dot(node) {
  if (!node || typeof node !== 'object') return null;
  if (node.styles?.size?.[0] === 6) return node.styles.bg?.[0] ?? null;
  for (const child of node.children ?? []) { const found = dot(child); if (found) return found; }
  return null;
}

test('tab marks follow checked and done acknowledgements, and return for a new turn', () => {
  const agent = { address: 't', status: 'done', since: 10 }, terminal = { address: 't', labels: { 'workstreams.glance': '❓ Proceed?' } };
  const state = globalThis.__tabsTest = {
    agents: [agent], terminals: [terminal], panes: [{ tab: 'tab', terminal: 't', status: 'done', program: { agent: true, name: 'OMP' } }],
    spaces: [{ id: 'space', active: true, tabs: [{ id: 'tab', name: 'OMP', status: 'done', active: false }] }], shared: {},
  };
  const view = new Tabs(); view.init();
  const marker = () => dot(find(view.render({ notify() {} }), 'tab-tab'));
  assert.equal(marker(), 'pink');
  state.shared['workstreams.acks'] = { t: { kind: 'checked', token: ackToken(agent, terminal) } };
  assert.equal(marker(), 'calm');
  state.shared['workstreams.acks'].t.kind = 'done';
  assert.equal(marker(), null);
  agent.since++;
  assert.equal(marker(), 'pink');
  state.shared['workstreams.acks'].t = { kind: 'done', token: ackToken(agent, terminal) };
  terminal.labels['workstreams.glance'] = '❓ Another question?';
  assert.equal(marker(), 'pink');
});

test('a checked agent never hides another pane needing attention', () => {
  const agents = [{ address: 'a', status: 'blocked', since: 1 }, { address: 'b', status: 'blocked', since: 2 }];
  const terminals = agents.map(agent => ({ address: agent.address, labels: {} }));
  const state = globalThis.__tabsTest = {
    agents, terminals, panes: agents.map(agent => ({ tab: 'tab', terminal: agent.address, status: 'blocked' })),
    spaces: [{ id: 'space', active: true, tabs: [{ id: 'tab', name: 'Tab', status: 'blocked' }] }],
    shared: { 'workstreams.acks': { a: { kind: 'checked', token: ackToken(agents[0], terminals[0]) } } },
  };
  const view = new Tabs(); view.init();
  const marker = () => dot(find(view.render({ notify() {} }), 'tab-tab'));
  assert.equal(marker(), 'pink');
  state.shared['workstreams.acks'].b = { kind: 'done', token: ackToken(agents[1], terminals[1]) };
  assert.equal(marker(), 'calm');
});
