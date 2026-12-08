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
        if (key in object) return object[key];
        if (key === 'child') return child => { object.children.push(child); return proxy; };
        if (key === 'when') return (condition, apply) => { if (condition) apply(proxy); return proxy; };
        return (...args) => { object.styles[key] = args; return proxy; };
      } });
      return proxy;
    }
    export const div = element, svg = element, image = element;
  `,
  'gpui-base': `import { div } from 'gpui-kit'; export const h_flex = div;`,
  herdr: `
    const state = () => globalThis.__paneTest;
    export const agents = () => state().agents, panes = () => state().panes, terminals = () => state().terminals;
    export const props = () => ({ pane: 'p' }), shared = key => state().shared[key];
    export const run = () => {}, home = () => '/home';
    export const theme = () => ({ background: '#ffffff', foreground: '#111111', dim: '#555555', muted: '#888888', blocked: '#ff0000', ansi1: '#aa0000', ansi6: '#00aaaa', done: '#00ff00', working: '#0000ff' });
  `,
};
registerHooks({ resolve(specifier, context, next) {
  if (modules[specifier]) return { url: `data:text/javascript,${encodeURIComponent(modules[specifier])}`, shortCircuit: true };
  return next(specifier, context);
} });
const { default: Pane } = await import('../mods/workstreams-pane/main.js');

function content(node) {
  if (typeof node === 'string') return node;
  return node && typeof node === 'object' ? (node.children ?? []).map(content).join(' ') : '';
}
function dot(node) {
  if (!node || typeof node !== 'object') return null;
  if (node.styles?.size?.[0] === 7) return node.styles.bg?.[0] ?? null;
  for (const child of node.children ?? []) { const found = dot(child); if (found) return found; }
  return null;
}

test('pane header acknowledges an ask, hides marked-done status and restores a new turn', () => {
  const agent = { address: 't', status: 'done', since: 1 };
  const terminal = { address: 't', labels: { 'workstreams.glance': '❓ Proceed?' } };
  const state = globalThis.__paneTest = { agents: [agent], terminals: [terminal], panes: [{ pane: 'p', tab: 'tab', terminal: 't', status: 'done', program: { name: 'OMP', agent: true } }], shared: {} };
  const view = new Pane(); view.init();
  assert.match(content(view.render()), /Needs you/);
  state.shared['workstreams.acks'] = { t: { kind: 'checked', token: ackToken(agent, terminal) } };
  assert.doesNotMatch(content(view.render()), /Needs you/);
  assert.equal(dot(view.render()), '#00aaaa');
  state.shared['workstreams.acks'].t.kind = 'done';
  assert.equal(dot(view.render()), null);
  assert.doesNotMatch(content(view.render()), /Needs you/);
  agent.since++;
  assert.match(content(view.render()), /Needs you/);
  terminal.labels['workstreams.glance'] = '🚨 Critical';
  assert.match(content(view.render()), /Needs you now/);
  state.shared['workstreams.acks'].t = { kind: 'done', token: ackToken(agent, terminal) };
  assert.doesNotMatch(content(view.render()), /Needs you/);
  terminal.labels['workstreams.glance'] = '';
  assert.equal(dot(view.render()), '#00ff00');
});
