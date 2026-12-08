import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({ resolve(specifier, context, next) {
  if (specifier !== "herdr") return next(specifier, context);
  const source = `
    const state = () => globalThis.__movementTest;
    export const layoutOptions = () => ({});
    export const spaces = () => state().spaces;
    export const panes = () => state().panes;
    export const terminals = () => state().terminals;
    export const machines = () => state().machines;
    export const focused = () => state().focused;
    export const shared = key => state().shared[key];
    export const setShared = (key, value) => { state().shared[key] = value; };
    export const notify = value => state().notifications.push(value);
    export const run = (name, args) => state().run(name, args);
  `;
  return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
} });

const { availableWorkstreams, cancelTerminalMove, closesWorkstream, drainTerminalMoves, moveTerminal, queueTerminalMove, terminalMoveStatus, terminalSource } = await import("../mods/workstreams/movement.js");
const { menuItems } = await import("../mods/workstreams-menu/items.js");

const space = (id, machine, tabs) => ({ id, name: id, machine, tabs });
const tab = (id, panes) => ({ id, panes });

test("queued moves drain serially and continue after a failed move", async () => {
  const first = { terminal: "t1", destination: { name: "one" }, goThere: false, confirmedClose: null };
  const second = { terminal: "t2", destination: { name: "two" }, goThere: true, confirmedClose: "source" };
  const state = globalThis.__movementTest = { shared: { "workstreams.terminalMoves": [first, second] }, notifications: [] };
  const started = [], cx = {};
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const task = drainTerminalMoves(cx, async (terminal, destination, goThere, confirmedClose, taskCx) => {
    started.push({ terminal, destination, goThere, confirmedClose, taskCx });
    if (terminal === "t1") { await gate; throw new Error("first move failed"); }
  });
  assert.deepEqual(started.map(item => item.terminal), ["t1"]);
  assert.deepEqual(state.shared["workstreams.terminalMoves"], [second]);
  release();
  await task;
  assert.deepEqual(started, [{ ...first, taskCx: cx }, { ...second, taskCx: cx }]);
  assert.deepEqual(state.shared["workstreams.terminalMoves"], []);
  assert.match(state.notifications[0].body, /first move failed/);
});

test("cancelling a queued move drops only that request", async () => {
  const state = globalThis.__movementTest = { shared: {}, notifications: [] };
  const request = id => ({ id, terminal: id, destination: { name: id }, goThere: false, confirmedClose: null });
  queueTerminalMove(request("first"));
  queueTerminalMove(request("cancelled"));
  queueTerminalMove(request("last"));
  let release;
  const gate = new Promise(resolve => { release = resolve; }), started = [];
  const worker = drainTerminalMoves({}, async terminal => { started.push(terminal); if (terminal === "first") await gate; });
  assert.equal(cancelTerminalMove("cancelled"), "cancelled");
  release();
  await worker;
  assert.deepEqual(started, ["first", "last"]);
  assert.equal(terminalMoveStatus("cancelled"), undefined);
  assert.equal(terminalMoveStatus("last").phase, "done");
  assert.deepEqual(state.notifications, []);
});

test("cancelling while waiting for a destination stops before any move command", async () => {
  const source = space("source", null, [tab("a", 2)]);
  const state = globalThis.__movementTest = {
    spaces: [source], machines: [{ name: null, layout: "ready" }],
    panes: [{ pane: "p", tab: "a", terminal: "t" }], terminals: [{ address: "t", state: "live" }], focused: null,
    shared: { "workstreams.pendingProjects": { other: { name: "P: child", project: "P", machine: null, previous: ["source"], expires: Date.now() + 60000 } } },
    commands: [], notifications: [], run(name, args) { this.commands.push([name, args]); },
  };
  queueTerminalMove({ id: "move", terminal: "t", destination: { name: "P: child", workstream: { name: "P: child", group: "P" } }, goThere: false, confirmedClose: null });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const worker = drainTerminalMoves({ sleep: () => gate });
  assert.equal(terminalMoveStatus("move").phase, "running");
  assert.equal(cancelTerminalMove("move"), "cancelled");
  release();
  await worker;
  assert.deepEqual(state.commands, []);
  assert.deepEqual(state.notifications, []);
  assert.equal(terminalMoveStatus("move"), undefined);
});

test("a move already parking must finish after cancellation is requested", async () => {
  const source = space("source", null, [tab("a", 2)]), target = space("target", null, [tab("b", 1)]);
  const state = globalThis.__movementTest = {
    spaces: [source, target], machines: [{ name: null, layout: "ready" }],
    panes: [{ pane: "p", tab: "a", terminal: "t" }], terminals: [{ address: "t", state: "live" }], focused: null,
    shared: {}, commands: [], notifications: [],
    run(name, args) {
      this.commands.push([name, args]);
      if (name === "terminal.keep") { target.tabs.push(tab("new", 1)); this.panes.push({ pane: "new-pane", tab: "new", terminal: "t" }); }
    },
  };
  queueTerminalMove({ id: "move", terminal: "t", destination: { space: target }, goThere: true, confirmedClose: null });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const worker = drainTerminalMoves({ async sleep() { await gate; state.panes = []; } });
  assert.equal(terminalMoveStatus("move").phase, "committed");
  assert.equal(cancelTerminalMove("move"), "finishing");
  release();
  await worker;
  assert.equal(terminalMoveStatus("move").phase, "done");
  assert.ok(state.commands.some(([name]) => name === "terminal.keep"));
  assert.equal(state.panes[0].terminal, "t");
  assert.deepEqual(state.notifications, []);
});

test("creating a destination is already too far along to cancel", async () => {
  const source = space("source", null, [tab("a", 2)]);
  const state = globalThis.__movementTest = {
    spaces: [source], machines: [{ name: null, layout: "ready" }],
    panes: [{ pane: "p", tab: "a", terminal: "t" }], terminals: [{ address: "t", state: "live" }], focused: null,
    shared: {}, commands: [], notifications: [],
    run(name, args) {
      this.commands.push([name, args]);
      if (name === "terminal.park") this.panes = [];
      if (name === "terminal.keep") { this.spaces[1].tabs.push(tab("new", 1)); this.panes.push({ pane: "new-pane", tab: "new", terminal: "t" }); }
    },
  };
  queueTerminalMove({ id: "move", terminal: "t", destination: { name: "target" }, goThere: true, confirmedClose: null });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const worker = drainTerminalMoves({ async sleep() { await gate; state.spaces.push(space("target", null, [])); } });
  assert.equal(cancelTerminalMove("move"), "finishing");
  release();
  await worker;
  assert.equal(terminalMoveStatus("move").phase, "done");
  assert.ok(state.commands.some(([name]) => name === "terminal.keep"));
  assert.equal(state.panes[0].terminal, "t");
});

test("a committed move completes and clears its status after its dialog is dismissed", async () => {
  const state = globalThis.__movementTest = { shared: {}, notifications: [] };
  queueTerminalMove({ id: "move", terminal: "t", destination: { name: "target" }, goThere: false, confirmedClose: null });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const worker = drainTerminalMoves({}, async (_terminal, _destination, _goThere, _confirmedClose, _cx, control) => { control.commit(); await gate; });
  assert.equal(cancelTerminalMove("move", true), "finishing");
  release();
  await worker;
  assert.equal(terminalMoveStatus("move"), undefined);
  assert.deepEqual(state.notifications, []);
});

test("adopting a pane-less terminal commits before keeping it", async () => {
  const target = space("target", null, [tab("b", 1)]);
  let cancellation;
  const state = globalThis.__movementTest = {
    spaces: [target], machines: [{ name: null, layout: "ready" }], panes: [],
    terminals: [{ address: "t", state: "live" }], focused: null, shared: {}, notifications: [],
    run(name) {
      if (name === "terminal.keep") {
        cancellation = cancelTerminalMove("move");
        target.tabs.push(tab("new", 1));
        this.panes.push({ pane: "new-pane", tab: "new", terminal: "t" });
      }
    },
  };
  queueTerminalMove({ id: "move", terminal: "t", destination: { space: target }, goThere: true, confirmedClose: null });
  await drainTerminalMoves({ async sleep() {} });
  assert.equal(cancellation, "finishing");
  assert.equal(terminalMoveStatus("move").phase, "done");
  assert.equal(state.panes[0].terminal, "t");
});

test("a failed move reports its error to the waiting dialog", async () => {
  const state = globalThis.__movementTest = { shared: {}, notifications: [] };
  queueTerminalMove({ id: "move", terminal: "t", destination: { name: "target" }, goThere: false, confirmedClose: null });
  await drainTerminalMoves({}, async () => { throw new Error("destination disappeared"); });
  assert.deepEqual(terminalMoveStatus("move"), { phase: "failed", error: "destination disappeared" });
  assert.match(state.notifications[0].body, /destination disappeared/);
});

test("resolves terminal sources and limits destinations to other workstreams on the same machine", () => {
  const all = [space("one", null, [tab("a", 1)]), space("two", null, [tab("b", 1)]), space("remote", "host", [tab("host/c", 1)])];
  const source = terminalSource("t1", [{ pane: "p1", terminal: "t1", tab: "a" }], all);
  assert.equal(source.space.id, "one");
  assert.equal(source.tab.id, "a");
  assert.deepEqual(availableWorkstreams(all.map(space => ({ space })), source).map(item => item.space.id), ["two"]);
  const remote = terminalSource("host/t7", [], all);
  assert.equal(remote.machine, "host");
  assert.equal(remote.pane, null);
  assert.deepEqual(availableWorkstreams(all.map(space => ({ space })), remote).map(item => item.space.id), ["remote"]);
});

test("only the last pane in the last tab requires a closing confirmation", () => {
  const pane = { pane: "p", terminal: "t", tab: "a" };
  const source = spaces => terminalSource("t", [pane], spaces);
  assert.equal(closesWorkstream(source([space("one", null, [tab("a", 1)])])), true);
  assert.equal(closesWorkstream(source([space("one", null, [tab("a", 2)])])), false);
  assert.equal(closesWorkstream(source([space("one", null, [tab("a", 1), tab("b", 1)])])), false);
  assert.equal(closesWorkstream(terminalSource("t", [], [])), false);
});

test("moving waits for park, preserves the original focus, and names the new tab and pane", async () => {
  const source = space("source", null, [tab("a", 2)]), target = space("target", null, [tab("b", 1)]);
  const state = globalThis.__movementTest = {
    spaces: [source, target], machines: [{ name: null, layout: "ready" }],
    panes: [{ pane: "p1", tab: "a", terminal: "t1", name: "work" }, { pane: "p2", tab: "a", terminal: "t2" }],
    terminals: [{ address: "t1", state: "live" }], focused: { space: "source", tab: "a", pane: "p2" }, commands: [],
    run(name, args) {
      this.commands.push([name, args]);
      if (name === "terminal.park") this.parkPending = true;
      if (name === "terminal.keep") {
        assert.equal(this.parkPending, false, "keep must wait for parking");
        target.tabs.push(tab("new", 1));
        this.panes.push({ pane: "new-pane", tab: "new", terminal: "t1" });
      }
    },
  };
  const cx = { async sleep() { if (state.parkPending) { state.panes = state.panes.filter(p => p.terminal !== "t1"); state.parkPending = false; } } };
  await moveTerminal("t1", { space: target }, false, null, cx);
  assert.deepEqual(state.commands.map(command => command[0]), ["terminal.park", "space.select", "terminal.keep", "pane.rename", "tab.rename", "space.select", "tab.select", "pane.focus"]);
  assert.deepEqual(state.commands[4][1], { id: "new", name: "work" });
  assert.deepEqual(state.commands[3][1], { pane: "new-pane", name: "work" });
});

test('moving a terminal to a workstream without a space creates the named space and keeps the terminal there', async () => {
  const source = space('source', null, [tab('a', 2)]);
  const state = globalThis.__movementTest = {
    spaces: [source], machines: [{ name: null, layout: 'ready' }],
    panes: [{ pane: 'p', tab: 'a', terminal: 't', name: 'work' }], terminals: [{ address: 't', state: 'live' }], focused: null, commands: [],
    run(name, args) {
      this.commands.push([name, args]);
      if (name === 'space.new') this.spaces.push({ id: 'new', name: args.name, machine: null, tabs: [tab('created', 1)] });
      if (name === 'terminal.park') this.panes = [];
      if (name === 'terminal.keep') { this.spaces[1].tabs.push(tab('moved', 1)); this.panes.push({ pane: 'moved-pane', tab: 'moved', terminal: 't' }); }
    },
  };
  await moveTerminal('t', { name: 'P: parent' }, true, null, { async sleep() {} });
  assert.deepEqual(state.commands[0], ['space.new', { name: 'P: parent', machine: '', focus: false }]);
  assert.ok(state.commands.some(([name, args]) => name === 'space.select' && args.id === 'new'));
  assert.ok(state.commands.some(([name, args]) => name === 'terminal.keep' && args.terminal === 't'));
  assert.equal(state.panes[0].tab, 'moved');
});

test('a queued move reuses the newly appeared space in the selected project', async () => {
  const source = space('source', null, [tab('a', 2)]);
  const other = { ...space('other', null, [tab('b', 1)]), name: 'P: parent' };
  const target = { ...space('target', null, [tab('c', 1)]), name: 'P: parent' };
  const state = globalThis.__movementTest = {
    spaces: [source, other, target], machines: [{ name: null, layout: 'ready' }],
    panes: [{ pane: 'p', tab: 'a', terminal: 't' }], terminals: [{ address: 't', state: 'live' }], focused: null,
    shared: { 'workstreams.projects': { other: 'P', target: 'Q' } }, commands: [],
    run(name, args) {
      this.commands.push([name, args]);
      if (name === 'terminal.park') this.panes = [];
      if (name === 'terminal.keep') { target.tabs.push(tab('moved', 1)); this.panes.push({ pane: 'moved-pane', tab: 'moved', terminal: 't' }); }
    },
  };
  const destination = { name: 'P: parent', workstream: { name: 'P: parent', group: 'Q', withoutSpace: true } };
  await moveTerminal('t', destination, true, null, { async sleep() {} });
  assert.ok(!state.commands.some(([name]) => name === 'space.new'));
  assert.ok(state.commands.some(([name, args]) => name === 'space.select' && args.id === 'target'));
  assert.equal(state.panes[0].tab, 'moved');
});

test('failed terminal creation clears only its own project reservation', async () => {
  const source = space('source', null, [tab('a', 2)]), child = { ...space('child', null, [tab('b', 1)]), name: 'P: parent: child' };
  const unrelated = { project: 'R', machine: null, previous: ['source'], expires: Date.now() + 60000 };
  const state = globalThis.__movementTest = {
    spaces: [source, child], machines: [{ name: null, layout: 'ready' }],
    panes: [{ pane: 'p', tab: 'a', terminal: 't' }], terminals: [{ address: 't', state: 'live' }], focused: null,
    shared: { 'workstreams.projects': { child: 'Q' }, 'workstreams.pendingProjects': { 'R: pending': unrelated } },
    run(name) { if (name === 'space.new') throw new Error('creation failed'); },
  };
  const destination = { name: 'P: parent', workstream: { name: 'P: parent', group: 'Q', withoutSpace: true } };
  await assert.rejects(moveTerminal('t', destination, false, null, { async sleep() {} }), /creation failed/);
  assert.deepEqual(state.shared['workstreams.pendingProjects'], { 'R: pending': unrelated });
  assert.deepEqual(state.shared['workstreams.projects'], { child: 'Q' });
});

test('a queued move cannot steal an in-flight same-name creation in another project', async () => {
  const source = space('source', null, [tab('a', 2)]), child = { ...space('child', null, [tab('b', 1)]), name: 'P: parent: child' };
  const pending = { project: 'P', machine: null, previous: ['source', 'child'], expires: Date.now() + 60000 };
  const state = globalThis.__movementTest = {
    spaces: [source, child], machines: [{ name: null, layout: 'ready' }],
    panes: [{ pane: 'p', tab: 'a', terminal: 't' }], terminals: [{ address: 't', state: 'live' }], focused: null,
    shared: { 'workstreams.projects': { child: 'Q' }, 'workstreams.pendingProjects': { 'P: parent': pending } }, commands: [],
    run(name) { this.commands.push(name); },
  };
  const destination = { name: 'P: parent', workstream: { name: 'P: parent', group: 'Q', withoutSpace: true } };
  await assert.rejects(moveTerminal('t', destination, false, null, { async sleep() {} }), /another project/);
  assert.deepEqual(state.shared['workstreams.pendingProjects'], { 'P: parent': pending });
  assert.deepEqual(state.commands, []);
});

test('creating a queued destination assigns its new space to the selected project', async () => {
  const source = space('source', null, [tab('a', 2)]), child = { ...space('child', null, [tab('b', 1)]), name: 'P: parent: child' };
  const state = globalThis.__movementTest = {
    spaces: [source, child], machines: [{ name: null, layout: 'ready' }],
    panes: [{ pane: 'p', tab: 'a', terminal: 't' }], terminals: [{ address: 't', state: 'live' }], focused: null,
    shared: { 'workstreams.projects': { child: 'Q' } }, commands: [],
    run(name, args) {
      this.commands.push([name, args]);
      if (name === 'space.new') this.spaces.push({ ...space('new', null, [tab('created', 1)]), name: args.name });
      if (name === 'terminal.park') this.panes = [];
      if (name === 'terminal.keep') { this.spaces[2].tabs.push(tab('moved', 1)); this.panes.push({ pane: 'mwed', tab: 'moved', terminal: 't' }); }
    },
  };
  const destination = { name: 'P: parent', workstream: { name: 'P: parent', group: 'Q', withoutSpace: true } };
  await moveTerminal('t', destination, false, null, { async sleep() {} });
  assert.equal(state.shared['workstreams.projects'].new, 'Q');
  assert.deepEqual(state.shared['workstreams.pendingProjects'], {});
});

test('an expired reservation for the same workstream does not block creating it', async () => {
  const source = space('source', null, [tab('a', 2)]), child = { ...space('child', null, [tab('b', 1)]), name: 'P: parent: child' };
  const key = `\u0000terminal:${JSON.stringify(['P: parent', null, 'Q'])}`;
  const state = globalThis.__movementTest = {
    spaces: [source, child], machines: [{ name: null, layout: 'ready' }],
    panes: [{ pane: 'p', tab: 'a', terminal: 't' }], terminals: [{ address: 't', state: 'live' }], focused: null,
    shared: { 'workstreams.projects': { child: 'Q' }, 'workstreams.pendingProjects': { [key]: { name: 'P: parent', project: 'Q', machine: null, previous: [], expires: Date.now() - 1 } } }, commands: [],
    run(name, args) {
      this.commands.push([name, args]);
      if (name === 'space.new') this.spaces.push({ ...space('new', null, [tab('created', 1)]), name: args.name });
      if (name === 'terminal.park') this.panes = [];
      if (name === 'terminal.keep') { this.spaces[2].tabs.push(tab('moved', 1)); this.panes.push({ pane: 'mwed', tab: 'moved', terminal: 't' }); }
    },
  };
  const destination = { name: 'P: parent', workstream: { name: 'P: parent', group: 'Q', withoutSpace: true } };
  await moveTerminal('t', destination, false, null, { async sleep() {} });
  assert.equal(state.commands.filter(([name]) => name === 'space.new').length, 1);
  assert.equal(state.shared['workstreams.projects'].new, 'Q');
  assert.deepEqual(state.shared['workstreams.pendingProjects'], {});
});

test('a confirmed edge move puts the new tab around the current target tab', async () => {
  for (const [place, expected] of [['before', 1], ['after', 2]]) {
    const source = space('source', null, [tab('a', 2)]), target = space('target', null, [tab('b', 1), tab('c', 1)]);
    const state = globalThis.__movementTest = {
      spaces: [source, target], machines: [{ name: null, layout: 'ready' }],
      panes: [{ pane: 'p', tab: 'a', terminal: 't' }], terminals: [{ address: 't', state: 'live' }], focused: null, commands: [],
      run(name, args) {
        this.commands.push([name, args]);
        if (name === 'terminal.park') this.panes = [];
        if (name === 'terminal.keep') { target.tabs.push(tab('new', 1)); this.panes.push({ pane: 'new-pane', tab: 'new', terminal: 't' }); }
      },
    };
    await moveTerminal('t', { space: target, tab: 'b', place }, false, null, { async sleep() {} });
    assert.deepEqual(state.commands.find(([name]) => name === 'tab.move'), ['tab.move', { id: 'new', index: expected }]);
  }
});

test('edge moves tolerate a vanished anchor, a settled position and a new tab before its anchor', async () => {
  for (const [anchor, place, insertedFirst, vanished, expected] of [
    ['b', 'before', false, true, null], ['c', 'after', false, false, null],
    ['b', 'after', true, false, 2], ['c', 'before', true, false, 2],
  ]) {
    const source = space('source', null, [tab('a', 2)]), target = space('target', null, [tab('b', 1), tab('c', 1)]);
    const state = globalThis.__movementTest = {
      spaces: [source, target], machines: [{ name: null, layout: 'ready' }],
      panes: [{ pane: 'p', tab: 'a', terminal: 't' }], terminals: [{ address: 't', state: 'live' }], focused: null, commands: [],
      run(name, args) {
        this.commands.push([name, args]);
        if (name === 'terminal.park') this.panes = [];
        if (name === 'terminal.keep') {
          if (vanished) target.tabs = target.tabs.filter(item => item.id !== anchor);
          if (insertedFirst) target.tabs.unshift(tab('new', 1)); else target.tabs.push(tab('new', 1));
          this.panes.push({ pane: 'new-pane', tab: 'new', terminal: 't' });
        }
      },
    };
    await moveTerminal('t', { space: target, tab: anchor, place }, false, null, { async sleep() {} });
    const move = state.commands.find(([name]) => name === 'tab.move');
    assert.deepEqual(move, expected === null ? undefined : ['tab.move', { id: 'new', index: expected }]);
  }
});

test("a newly last pane cannot be moved without confirming closure", async () => {
  const state = globalThis.__movementTest = {
    spaces: [space("source", null, [tab("a", 1)]), space("target", null, [tab("b", 1)])], machines: [{ name: null, layout: "ready" }],
    panes: [{ pane: "p1", terminal: "t1", tab: "a" }], terminals: [{ address: "t1", state: "live" }], focused: null,
    run() { assert.fail("must not run a destructive command"); },
  };
  await assert.rejects(moveTerminal("t1", { space: state.spaces[1] }, false, null, { sleep() {} }), /would close/);
});

function failingMove({ closeSource = false, exitDuringPark = false, recoveryFails = false, timeoutAtTarget = false } = {}) {
  const source = space("source", null, [tab("a", closeSource ? 1 : 2)]);
  const target = space("target", null, [tab("b", 1)]);
  const state = globalThis.__movementTest = {
    spaces: [source, target], machines: [{ name: null, layout: "ready" }],
    panes: [{ pane: "p1", terminal: "t1", tab: "a", name: "lead" }],
    terminals: [{ address: "t1", state: "live" }], focused: null, commands: [], selected: null,
    run(name, args) {
      this.commands.push([name, args]);
      if (name === "terminal.park") {
        this.panes = [];
        if (closeSource) this.spaces = this.spaces.filter(item => item.id !== source.id);
        if (exitDuringPark) this.terminals[0].state = "finished";
      } else if (name === "space.select") this.selected = args.id;
      else if (name === "space.new") this.spaces.push({ ...space("recovery", null, [tab("recovery-shell", 1)]), name: args.name });
      else if (name === "terminal.keep") {
        if (this.selected === "target") { if (timeoutAtTarget) return; throw new Error("target keep failed"); }
        if (recoveryFails) throw new Error("recovery keep failed");
        const destination = this.spaces.find(item => item.id === this.selected);
        destination.tabs.push(tab("recovered-tab", 1));
        this.panes.push({ pane: "recovered-pane", terminal: "t1", tab: "recovered-tab" });
      }
    },
  };
  return { state, source, target, cx: { async sleep() {} } };
}

test("failed keep reattaches the live terminal to its existing source", async () => {
  const { state, target, cx } = failingMove();
  await assert.rejects(moveTerminal("t1", { space: target }, false, null, cx), /Terminal t1 was returned to source/);
  assert.equal(state.panes.find(pane => pane.terminal === "t1")?.tab, "recovered-tab");
  assert.equal(state.commands.filter(([name]) => name === "space.new").length, 0);
  assert.deepEqual(state.commands.find(([name]) => name === "pane.rename")[1], { pane: "recovered-pane", name: "lead" });
});

test("a timed-out asynchronous keep reattaches the parked terminal", async () => {
  const { state, target, cx } = failingMove({ timeoutAtTarget: true });
  await assert.rejects(moveTerminal("t1", { space: target }, false, null, cx), /returned to source.*timed out/);
  assert.equal(state.panes.find(pane => pane.terminal === "t1")?.tab, "recovered-tab");
});

test("failed keep recreates a closed source workstream before reattaching", async () => {
  const { state, target, cx } = failingMove({ closeSource: true });
  await assert.rejects(moveTerminal("t1", { space: target }, false, "source", cx), /Terminal t1 was returned to source/);
  assert.deepEqual(state.commands.find(([name]) => name === "space.new")[1], { name: "source", machine: "", focus: false });
  assert.equal(state.panes.find(pane => pane.terminal === "t1")?.tab, "recovered-tab");
});

test("failed recovery reports the parked terminal and exact keep command", async () => {
  const { target, cx } = failingMove({ closeSource: true, recoveryFails: true });
  await assert.rejects(moveTerminal("t1", { space: target }, false, "source", cx), error => {
    assert.match(error.message, /terminal t1/i);
    assert.ok(error.message.includes(`herdr-app do terminal.keep '{"terminal":"t1"}'`));
    return true;
  });
});

test("a terminal that exits during park is not kept or recreated", async () => {
  const { state, target, cx } = failingMove({ closeSource: true, exitDuringPark: true });
  await assert.rejects(moveTerminal("t1", { space: target }, false, "source", cx), /Terminal t1 exited/);
  assert.equal(state.commands.some(([name]) => name === "terminal.keep" || name === "space.new"), false);
});

test("move restores focus to a terminal shown outside a pane", async () => {
  const { state, target, cx } = failingMove();
  state.focused = { space: "source", tab: "a", pane: null, terminal: "layout-terminal" };
  state.terminals.push({ address: "layout-terminal", state: "live" });
  await assert.rejects(moveTerminal("t1", { space: target }, false, null, cx));
  assert.deepEqual(state.commands.at(-1), ["pane.focus", { terminal: "layout-terminal" }]);
});

test("move and go there focuses the moved terminal after keep resolves", async () => {
  const source = space("source", null, [tab("a", 2)]), target = space("target", null, [tab("b", 1)]);
  const state = globalThis.__movementTest = {
    spaces: [source, target], machines: [{ name: null, layout: "ready" }],
    panes: [{ pane: "p1", terminal: "t1", tab: "a" }], terminals: [{ address: "t1", state: "live" }], focused: null, commands: [],
    run(name, args) {
      this.commands.push([name, args]);
      if (name === "terminal.park") this.panes = [];
      if (name === "terminal.keep") { target.tabs.push(tab("moved-tab", 1)); this.panes.push({ pane: "moved-pane", terminal: "t1", tab: "moved-tab" }); }
    },
  };
  await moveTerminal("t1", { space: target }, true, null, { async sleep() {} });
  assert.deepEqual(state.commands.slice(-3), [["space.select", { id: "target" }], ["tab.select", { id: "moved-tab" }], ["pane.focus", { pane: "moved-pane" }]]);
});


const shippedPane = [
  ["Rename", "pane.rename", { pane: "p" }],
  ["Split right", "pane.split", { direction: "right", pane: "p" }],
  ["Split down", "pane.split", { direction: "down", pane: "p" }],
  ["Zoom", "pane.zoom", { pane: "p" }],
  ["Send right-clicks to pane", "terminal.right_click", { terminal: "t", to: "program" }],
  ["Send back to parent", "terminal.park", { terminal: "t" }],
  ["Close pane", "pane.close", { pane: "p" }],
];
const withoutMove = list => list.filter(item => item[1] !== "workstreams.move-terminal");

test("terminal menu preserves shipped pane actions, including parent and pane-less cases", () => {
  const all = [{ address: "t", parent: "parent", labels: {}, state: "live" }, { address: "parent", name: "parent" }];
  const p = { tab: "pane", target: { pane: "p", terminal: "t" } };
  const result = menuItems(p, null, all, [{ pane: "p" }]);
  assert.deepEqual(withoutMove(result), shippedPane);
  assert.deepEqual(result.find(item => item[1] === "workstreams.move-terminal"), ["Move to workstream…", "workstreams.move-terminal", { terminal: "t" }]);
  assert.deepEqual(withoutMove(menuItems(p, null, all, [])), shippedPane.slice(4, 6));
  all[0].labels["herdr.right-click"] = "program";
  assert.deepEqual(withoutMove(menuItems(p, null, all, []))[0], ["Use Herdr right-click menu", "terminal.right_click", { terminal: "t", to: "menu" }]);
  all[0].state = "finished";
  assert.equal(menuItems(p, null, all, [{ pane: "p" }]).some(item => item[1] === "workstreams.move-terminal"), false);
  assert.equal(menuItems(p, null, [], [{ pane: "p" }]).some(item => item[1] === "workstreams.move-terminal"), false);
});

test("non-pane menus retain all shipped items and worktree variants", () => {
  const p = { target: { id: "id", space: "s" } };
  assert.deepEqual(menuItems({ ...p, tab: "tab" }, null, [], []), [["Rename", "tab.rename", { id: "id" }], ["New tab", "tab.new", { space: "s" }], ["Close", "tab.close", { id: "id" }]]);
  assert.deepEqual(menuItems({ ...p, tab: "space" }, "linked", [], []), [["Rename", "space.rename", { id: "id" }], ["New worktree", "worktree", { space: "id", action: "new" }], ["Open worktree", "worktree", { space: "id", action: "open" }], ["Remove worktree", "worktree", { space: "id", action: "remove" }], ["Close", "space.close", { id: "id" }]]);
  assert.deepEqual(menuItems({}, null, [], []), [["New space", "space.new", {}], ["Keybinds", "app.help", {}], ["Theme: graphite", "app.theme", { name: "graphite" }], ["Theme: ink", "app.theme", { name: "ink" }], ["Theme: moss", "app.theme", { name: "moss" }], ["Theme: atom one dark", "app.theme", { name: "atom-one-dark" }]]);
});
