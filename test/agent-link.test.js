import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const herdr = `
  const state = () => globalThis.__agentLinkTest;
  export const terminals = () => state().terminals;
  export const run = (name, args) => state().commands.push({ name, args });
  export const notify = notification => state().notifications.push(notification);
  export const focused = () => state().focused ?? null, shared = key => state().shared?.[key];
  export const setShared = (key, value) => { (state().shared ??= {})[key] = value; state().commands.push({ name: 'setShared', args: { key } }); };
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

test('remembers where she was before each jump, for local, remote and sub-agent targets', () => {
  const state = globalThis.__agentLinkTest = {
    terminals: [
      { address: 't1q', state: 'live', status: 'working' },
      { address: 'ws/t19', state: 'live', status: 'done' },
      { address: 'ws/t2a', state: 'live', status: 'working', parent: 'ws/t19' },
    ], commands: [], notifications: [],
    focused: { space: 's1', tab: 'tab1', pane: 'p1', terminal: 't1', shown: null, agent: null },
  };
  const here = { space: 's1', tab: 'tab1', pane: 'p1', terminal: 't1', shown: null };
  handleLink(click('herdr://agent/ws/t19'));
  // Captured before agent.focus moves her.
  assert.deepEqual(state.commands, [{ name: 'setShared', args: { key: 'agent-link.back' } }, { name: 'agent.focus', args: { terminal: 'ws/t19' } }]);
  assert.deepEqual(state.shared['agent-link.back'], [here]);

  // The same place twice is one entry; a remote place keeps its machine-prefixed ids.
  handleLink(click('herdr://agent/t1q'));
  state.focused = { space: 'ws/s2', tab: 'ws/tab3', pane: 'ws/p3', terminal: 'ws/t19', shown: null, agent: null };
  handleLink(click('herdr://agent/t2a', 'ws'));
  const remote = { space: 'ws/s2', tab: 'ws/tab3', pane: 'ws/p3', terminal: 'ws/t19', shown: null };
  assert.deepEqual(state.shared['agent-link.back'], [here, remote]);
  assert.deepEqual(state.commands.at(-1), { name: 'agent.focus', args: { terminal: 'ws/t2a' } });

  // A link to the agent she is already looking at adds nothing; the list keeps the newest 20.
  const before = state.commands.length;
  handleLink(click('herdr://agent/ws/t19'));
  assert.deepEqual(state.commands.slice(before), [{ name: 'agent.focus', args: { terminal: 'ws/t19' } }]);
  for (let i = 0; i < 25; i++) {
    state.focused = { space: 's1', tab: `tab${i}`, pane: null, terminal: null, shown: null, agent: null };
    handleLink(click('herdr://agent/t1q'));
  }
  const history = state.shared['agent-link.back'];
  assert.equal(history.length, 20);
  assert.equal(history.at(-1).tab, 'tab24');
});

test('a pane showing a sub-agent counts as looking at the sub-agent, not its own terminal', () => {
  const state = globalThis.__agentLinkTest = {
    terminals: [{ address: 't1', state: 'live', status: 'idle' }, { address: 't1s', state: 'live', status: 'working', parent: 't1' }],
    commands: [], notifications: [],
    focused: { space: 's1', tab: 'tab1', pane: 'p1', terminal: 't1', shown: 't1s', agent: null },
  };
  handleLink(click('herdr://agent/t1s'));
  assert.equal(state.shared, undefined);
  handleLink(click('herdr://agent/t1'));
  assert.deepEqual(state.shared['agent-link.back'], [{ space: 's1', tab: 'tab1', pane: 'p1', terminal: 't1', shown: 't1s' }]);
});
