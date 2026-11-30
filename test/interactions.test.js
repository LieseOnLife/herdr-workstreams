import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const modules = {
  "gpui-kit": 'export const div = () => {}',
  "gpui-base": 'export const v_flex = () => {}, h_flex = () => {}, InputState = {}, Input = {}, ScrollHandle = {}',
  herdr: `
    const state = () => globalThis.__workstreamsTest;
    export const spaces = () => state().spaces;
    export const machines = () => state().machines;
    export const home = () => '/home';
    export const shared = key => state().shared[key];
    export const setShared = (key, value) => { state().shared[key] = value; };
    export const run = (name, args) => state().run(name, args);
    export const exec = async () => ({ code: 0, stdout: [...state().files.keys()].join('\\0') + '\\0', stderr: '' });
    export const readTextFile = async path => state().files.get(path) ?? null;
    export const writeTextFile = async (path, text, expected) => state().write(path, text, expected);
    export const closeOverlay = () => {}, openOverlay = () => {}, notify = () => {}, theme = () => ({});
  `,
};
registerHooks({ resolve(specifier, context, next) {
  if (modules[specifier]) return { url: `data:text/javascript,${encodeURIComponent(modules[specifier])}`, shortCircuit: true };
  return next(specifier, context);
} });

const { renameWorkstream } = await import("../mods/workstreams/interactions.js");
const original = name => `---\nherdr_spaces:\n  - ${name}\n---\nbody\n`;
const space = { id: "s1", name: "old", machine: null };

function fixture() {
  const state = {
    spaces: [space], machines: [{ name: null, layout: "ready" }], shared: {},
    files: new Map([["/vault/a.md", original("old")], ["/vault/b.md", original("old")], ["/vault/unrelated.md", original("other")]]),
    commands: [], writes: [],
    run(name, args) { this.commands.push({ name, args, files: new Map(this.files) }); },
    async write(path, text, expected) {
      assert.equal(this.files.get(path), expected);
      this.writes.push(path);
      this.files.set(path, text);
    },
  };
  globalThis.__workstreamsTest = state;
  return state;
}

test("rename updates only matching notes before changing the space", async () => {
  const state = fixture();
  await renameWorkstream(space, "new", ["/vault"]);
  assert.deepEqual(state.writes, ["/vault/a.md", "/vault/b.md"]);
  assert.equal(state.commands[0].name, "space.rename");
  assert.match(state.commands[0].files.get("/vault/a.md"), /"new"/);
  assert.match(state.commands[0].files.get("/vault/b.md"), /"new"/);
  assert.equal(state.files.get("/vault/unrelated.md"), original("other"));
});

test("failed note write rolls earlier changes back without renaming", async () => {
  const state = fixture(), write = state.write;
  state.write = async function(path, text, expected) {
    if (path === "/vault/b.md") throw new Error("write failed");
    return write.call(this, path, text, expected);
  };
  await assert.rejects(renameWorkstream(space, "new", ["/vault"]), /write failed/);
  assert.equal(state.files.get("/vault/a.md"), original("old"));
  assert.equal(state.files.get("/vault/b.md"), original("old"));
  assert.deepEqual(state.commands, []);
});

test("dismissal during a write rolls it back and never renames", async () => {
  const state = fixture(), write = state.write;
  let release, started;
  const waiting = new Promise(resolve => { release = resolve; });
  const writing = new Promise(resolve => { started = resolve; });
  state.write = async function(path, text, expected) {
    await write.call(this, path, text, expected);
    if (this.writes.length === 1) { started(); await waiting; }
  };
  let alive = true;
  const operation = renameWorkstream(space, "new", ["/vault"], () => alive);
  await writing;
  alive = false;
  release();
  await assert.rejects(operation, /Dialog dismissed/);
  assert.equal(state.files.get("/vault/a.md"), original("old"));
  assert.deepEqual(state.commands, []);
});

test("unavailable machine rejects rename before editing notes", async () => {
  const state = fixture();
  state.machines[0].layout = "unavailable";
  await assert.rejects(renameWorkstream(space, "new", ["/vault"]), /not ready/);
  assert.deepEqual(state.writes, []);
  assert.deepEqual(state.commands, []);
});
