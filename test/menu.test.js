import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { ackToken } from '../mods/workstreams/glance.js';
import { menuItems } from '../mods/workstreams-menu/items.js';

const modules = {
  'gpui-kit': 'export class View {}\nexport const div = () => {}, svg = () => {}',
  'gpui-base': 'export const v_flex = () => {}, h_flex = () => {}',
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

test('terminal Mark done is offered for an ask and enqueues its address', () => {
  const agent = { address: 't', status: 'done', since: 12 }, terminal = { address: 't', state: 'live', labels: { 'workstreams.glance': '❓ Proceed?' } };
  const state = globalThis.__menuTest = { agents: [agent], terminals: [terminal], panes: [{ pane: 'p' }], props: { tab: 'pane', target: { pane: 'p', terminal: 't' }, overlay: 'overlay' }, shared: {}, commands: [] };
  const items = () => menuItems(state.props, null, state.terminals, state.panes, state.agents, state.shared['workstreams.acks']);
  const index = items().findIndex(item => item[1] === 'workstreams.mark-done');
  assert.ok(index >= 0);
  new Menu().choose(index, {});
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
