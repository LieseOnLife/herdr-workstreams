import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const herdr = `
  const state = () => globalThis.__backTest;
  export const spaces = () => state().spaces, panes = () => state().panes, terminals = () => state().terminals, focused = () => state().focused;
  export const shared = key => state().shared[key], setShared = (key, value) => { state().shared[key] = value; };
  export const notify = notification => state().notifications.push(notification);
  export const run = (name, args) => { if (state().fail === name) throw new Error(name + ' failed'); state().commands.push({ name, args }); };
`;
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'herdr') return { url: `data:text/javascript,${encodeURIComponent(herdr)}`, shortCircuit: true };
  return next(specifier, context);
} });
const { goBack } = await import('../mods/workstreams-tabs/back.js');

const space = (id, ...tabs) => ({ id, name: id, tabs: tabs.map(tab => ({ id: tab })) });
function fixture(history, over = {}) {
  return globalThis.__backTest = {
    spaces: [space('s1', 'tab1', 'tab2'), space('ws/s2', 'ws/tab3')],
    panes: [{ pane: 'p1', terminal: 't1', tab: 'tab1' }, { pane: 'p2', terminal: 't2', tab: 'tab2' }, { pane: 'ws/p3', terminal: 'ws/t3', tab: 'ws/tab3' }],
    terminals: [{ address: 't1', state: 'live' }, { address: 't9', state: 'live' }],
    focused: null, shared: { 'agent-link.back': history }, notifications: [], commands: [], fail: null, ...over,
  };
}
const entry = (tab, pane, terminal, space = 's1', shown = null) => ({ space, tab, pane, terminal, shown });
const restore = (space, tab, pane, shown = null) => [
  { name: 'space.select', args: { id: space } }, { name: 'tab.select', args: { id: tab } },
  ...(pane ? [{ name: 'pane.focus', args: { pane } }, { name: 'terminal.show', args: shown ? { terminal: shown, pane } : { pane } }] : []),
];

test('Back returns to the exact space, tab and pane, newest jump first, then does nothing harmful', () => {
  const state = fixture([entry('tab2', 'p2', 't2'), entry('ws/tab3', 'ws/p3', 'ws/t3', 'ws/s2')]);
  goBack();
  assert.deepEqual(state.commands, restore('ws/s2', 'ws/tab3', 'ws/p3'));
  goBack();
  assert.deepEqual(state.commands.slice(4), restore('s1', 'tab2', 'p2'));
  assert.deepEqual(state.notifications, []);

  state.commands = [];
  goBack();
  assert.deepEqual(state.commands, []);
  assert.deepEqual(state.shared['agent-link.back'], []);
  assert.equal(state.notifications.pop().level, 'info');
});

test('a moved pane is followed, a closed pane falls back to its tab, a closed tab only warns', () => {
  // p2 now sits in tab1 (moved); terminal t2 found through a new pane id in another tab.
  let state = fixture([entry('tab2', 'p2', 't2')], { panes: [{ pane: 'p2', terminal: 't2', tab: 'tab1' }] });
  goBack();
  assert.deepEqual(state.commands, restore('s1', 'tab1', 'p2'));
  assert.match(state.notifications.pop().body, /moved/);

  state = fixture([entry('tab2', 'p2', 't2')], { panes: [{ pane: 'p7', terminal: 't2', tab: 'tab1' }] });
  goBack();
  assert.deepEqual(state.commands, restore('s1', 'tab1', 'p7'));
  assert.match(state.notifications.pop().body, /moved/);

  state = fixture([entry('tab2', 'p-gone', 't-gone')]);
  goBack();
  assert.deepEqual(state.commands, restore('s1', 'tab2'));
  assert.match(state.notifications.pop().body, /closed; showing its tab/);

  state = fixture([entry('tab-gone', 'p-gone', 't-gone'), entry('tab1', 'p1', 't1')].reverse());
  goBack();
  assert.deepEqual(state.commands, []);
  const warning = state.notifications.pop();
  assert.equal(warning.level, 'warning');
  assert.match(warning.body, /closed/);
  assert.deepEqual(state.shared['agent-link.back'], [entry('tab1', 'p1', 't1')]);
});

test('a failing command or lookup becomes a toast instead of throwing', () => {
  let state = fixture([entry('tab1', 'p1', 't1')], { fail: 'tab.select' });
  assert.doesNotThrow(goBack);
  assert.deepEqual(state.commands, restore('s1', 'tab1').slice(0, 1));
  let error = state.notifications.pop();
  assert.equal(error.level, 'error');
  assert.match(error.body, /tab.select failed/);

  state = fixture([entry('tab1', 'p1', 't1')]);
  Object.defineProperty(state, 'spaces', { get() { throw new Error('layout unavailable'); } });
  assert.doesNotThrow(goBack);
  error = state.notifications.pop();
  assert.equal(error.level, 'error');
  assert.match(error.body, /layout unavailable/);
});

test('the pane shows again what it showed then: its own terminal, a live sub-agent, or its own when that one ended', () => {
  // Planned without reading focus back, so it holds when Back comes from another pane.
  let state = fixture([entry('tab1', 'p1', 't1')], { focused: { pane: 'p2', shown: null } });
  goBack();
  assert.deepEqual(state.commands, restore('s1', 'tab1', 'p1'));

  state = fixture([entry('tab1', 'p1', 't1', 's1', 't9')]);
  goBack();
  assert.deepEqual(state.commands, restore('s1', 'tab1', 'p1', 't9'));
  assert.deepEqual(state.notifications, []);

  state = fixture([entry('tab1', 'p1', 't1', 's1', 't-ended')]);
  goBack();
  assert.deepEqual(state.commands, restore('s1', 'tab1', 'p1'));
  assert.match(state.notifications.pop().body, /ended/);

  // No model pane (a peek or other overlay had the keyboard): the tab, nothing that could fail.
  state = fixture([entry('tab1', null, 't9')]);
  goBack();
  assert.deepEqual(state.commands, restore('s1', 'tab1'));
  assert.deepEqual(state.notifications, []);

  // A mod pane has no terminal to show.
  state = fixture([entry('tab1', 'pm', null)], { panes: [{ pane: 'pm', terminal: null, mod: 'files', tab: 'tab1' }] });
  goBack();
  assert.deepEqual(state.commands, restore('s1', 'tab1').concat({ name: 'pane.focus', args: { pane: 'pm' } }));
});
