import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const herdr = `
  const state = () => globalThis.__agentLinkTest;
  export const terminals = () => state().terminals;
  export const run = (name, args) => state().commands.push({ name, args });
  export const notify = notification => state().notifications.push(notification);
`;
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'herdr') return { url: `data:text/javascript,${encodeURIComponent(herdr)}`, shortCircuit: true };
  return next(specifier, context);
} });
const { handleLink } = await import('../mods/agent-link/link.js');
const click = (url, machine = null) => ({ link: { kind: 'url', url }, source: { machine } });

test('focuses reported agents without a core agent field, including source-relative remote links', () => {
  const state = globalThis.__agentLinkTest = {
    terminals: [
      { address: 't1q', state: 'live', agent: null, status: 'working' },
      { address: 'ws/t19', state: 'live', agent: null, status: 'done' },
      { address: 'ws3/t1', state: 'live', status: 'blocked' },
    ], commands: [], notifications: [],
  };
  for (const [url, source, target] of [
    ['herdr://agent/t1q', null, 't1q'],
    ['herdr://agent/ws/t19', null, 'ws/t19'],
    ['herdr://agent/t19', 'ws', 'ws/t19'],
    ['herdr://agent/ws3/t1', 'ws', 'ws3/t1'],
  ]) {
    assert.equal(handleLink(click(url, source)), 'handled');
    assert.deepEqual(state.commands.pop(), { name: 'agent.focus', args: { terminal: target } });
  }
  assert.deepEqual(state.notifications, []);
});

test('warns for missing, finished or non-agent terminals, and passes unrelated links', () => {
  const state = globalThis.__agentLinkTest = {
    terminals: [
      { address: 'ws/t2', state: 'live', status: null },
      { address: 'ws/t3', state: 'finished', status: 'done' },
    ], commands: [], notifications: [],
  };
  for (const terminal of ['ws/t1', 'ws/t2', 'ws/t3']) {
    assert.equal(handleLink(click(`herdr://agent/${terminal}`)), 'handled');
    const notification = state.notifications.pop();
    assert.equal(notification.level, 'warning');
    assert.ok(notification.body.includes(terminal));
  }
  assert.equal(handleLink(click('https://example.com/agent/t19')), 'pass');
  assert.equal(handleLink({ link: { kind: 'file' }, source: {} }), 'pass');
  assert.deepEqual(state.commands, []);
});
