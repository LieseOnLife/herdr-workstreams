import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({ resolve(specifier, context, next) {
  if (specifier !== "herdr") return next(specifier, context);
  const source = `
    const state = () => globalThis.__movementTest;
    export const spaces = () => state().spaces;
    export const panes = () => state().panes;
    export const terminals = () => state().terminals;
    export const machines = () => state().machines;
    export const focused = () => state().focused;
    export const run = (name, args) => state().run(name, args);
  `;
  return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
} });

const { availableWorkstreams, closesWorkstream, moveTerminal, terminalSource } = await import("../mods/workstreams/movement.js");
const { menuItems } = await import("../mods/workstreams-menu/items.js");

const space = (id, machine, tabs) => ({ id, name: id, machine, tabs });
const tab = (id, panes) => ({ id, panes });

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

test("a newly last pane cannot be moved without confirming closure", async () => {
  const state = globalThis.__movementTest = {
    spaces: [space("source", null, [tab("a", 1)]), space("target", null, [tab("b", 1)])], machines: [{ name: null, layout: "ready" }],
    panes: [{ pane: "p1", terminal: "t1", tab: "a" }], terminals: [{ address: "t1", state: "live" }], focused: null,
    run() { assert.fail("must not run a destructive command"); },
  };
  await assert.rejects(moveTerminal("t1", { space: state.spaces[1] }, false, null, { sleep() {} }), /would close/);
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
  const all = [{ address: "t", parent: "parent", labels: {} }, { address: "parent", name: "parent" }];
  const p = { tab: "pane", target: { pane: "p", terminal: "t" } };
  const result = menuItems(p, null, all, [{ pane: "p" }]);
  assert.deepEqual(withoutMove(result), shippedPane);
  assert.deepEqual(result.find(item => item[1] === "workstreams.move-terminal"), ["Move to workstream…", "workstreams.move-terminal", { terminal: "t" }]);
  assert.deepEqual(withoutMove(menuItems(p, null, all, [])), shippedPane.slice(4, 6));
  all[0].labels["herdr.right-click"] = "program";
  assert.deepEqual(withoutMove(menuItems(p, null, all, []))[0], ["Use Herdr right-click menu", "terminal.right_click", { terminal: "t", to: "menu" }]);
});

test("non-pane menus retain all shipped items and worktree variants", () => {
  const p = { target: { id: "id", space: "s" } };
  assert.deepEqual(menuItems({ ...p, tab: "tab" }, null, [], []), [["Rename", "tab.rename", { id: "id" }], ["New tab", "tab.new", { space: "s" }], ["Close", "tab.close", { id: "id" }]]);
  assert.deepEqual(menuItems({ ...p, tab: "space" }, "linked", [], []), [["Rename", "space.rename", { id: "id" }], ["New worktree", "worktree", { space: "id", action: "new" }], ["Open worktree", "worktree", { space: "id", action: "open" }], ["Remove worktree", "worktree", { space: "id", action: "remove" }], ["Close", "space.close", { id: "id" }]]);
  assert.deepEqual(menuItems({}, null, [], []), [["New space", "space.new", {}], ["Keybinds", "app.help", {}], ["Theme: graphite", "app.theme", { name: "graphite" }], ["Theme: ink", "app.theme", { name: "ink" }], ["Theme: moss", "app.theme", { name: "moss" }], ["Theme: atom one dark", "app.theme", { name: "atom-one-dark" }]]);
});
