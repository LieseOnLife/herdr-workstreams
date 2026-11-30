import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const modules = {
  "gpui-kit": 'export const div = () => {}',
  "gpui-base": 'export const v_flex = () => {}, h_flex = () => {}, InputState = {}, Input = {}, Scrollbar = {}, v_virtual_list = () => {}, VirtualListScrollHandle = {}',
  herdr: `
    const state = () => globalThis.__workstreamsTest;
    export const spaces = () => state().spaces;
    export const machines = () => state().machines;
    export const home = () => '/home';
    export const shared = key => state().shared[key];
    export const setShared = (key, value) => { state().shared[key] = value; };
    export const run = (name, args) => state().run(name, args);
    export const exec = async (...args) => state().exec ? state().exec(...args) : ({ code: 0, stdout: [...state().files.keys()].join('\\0') + '\\0', stderr: '' });
    export const readTextFile = async path => state().read ? state().read(path) : state().files.get(path) ?? null;
    export const writeTextFile = async (path, text, expected) => state().write(path, text, expected);
    export const closeOverlay = () => {}, openOverlay = () => {}, notify = () => {}, theme = () => ({});
  `,
};
registerHooks({ resolve(specifier, context, next) {
  if (modules[specifier]) return { url: `data:text/javascript,${encodeURIComponent(modules[specifier])}`, shortCircuit: true };
  return next(specifier, context);
} });

const { createWorkstream, renameAndLinkWorkstream, renameWorkstream, startPrAgent, WorkstreamDialog } = await import("../mods/workstreams/interactions.js");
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

test("creation never modifies a project note", async () => {
  const state = fixture();
  await createWorkstream("unrelated", { note: { path: "/vault/a.md" } });
  assert.deepEqual(state.writes, []);
  assert.equal(state.commands[0].name, "space.new");
});

test("rename and link commit together and clear both names from other notes", async () => {
  const state = fixture();
  state.files.set("/vault/selected.md", original("old"));
  state.files.set("/vault/new.md", original("new"));
  await renameAndLinkWorkstream(space, "new", "/vault/selected.md", ["/vault"]);
  assert.match(state.files.get("/vault/selected.md"), /"new"/);
  assert.doesNotMatch(state.files.get("/vault/selected.md"), /  - old/);
  assert.doesNotMatch(state.files.get("/vault/a.md"), /  - old/);
  assert.doesNotMatch(state.files.get("/vault/new.md"), /  - new/);
  assert.equal(state.commands[0].name, "space.rename");
});

test("rename and link roll back all notes when a later write fails", async () => {
  const state = fixture(), write = state.write;
  state.files.set("/vault/selected.md", original("other"));
  state.write = async function(path, text, expected) {
    if (path === "/vault/b.md") throw new Error("write failed");
    return write.call(this, path, text, expected);
  };
  await assert.rejects(renameAndLinkWorkstream(space, "new", "/vault/selected.md", ["/vault"]), /write failed/);
  assert.equal(state.files.get("/vault/selected.md"), original("other"));
  assert.equal(state.files.get("/vault/a.md"), original("old"));
  assert.deepEqual(state.commands, []);
});

test("scanner and note read failures prevent a rename", async () => {
  const state = fixture();
  state.exec = async () => ({ code: 2, stderr: "permission denied", stdout: "" });
  await assert.rejects(renameWorkstream(space, "new", ["/vault"]), /permission denied/);
  delete state.exec;
  state.read = async () => { throw new Error("read failed"); };
  await assert.rejects(renameWorkstream(space, "new", ["/vault"]), /read failed/);
  assert.deepEqual(state.commands, []);
  assert.deepEqual(state.writes, []);
});

test("own-project overrides follow a successful rename", async () => {
  const state = fixture();
  state.shared["workstreams.projects"] = { s1: "old", other: "Elsewhere" };
  await renameWorkstream(space, "new", ["/vault"]);
  assert.deepEqual(state.shared["workstreams.projects"], { s1: "new", other: "Elsewhere" });
});

test("a failed space rename restores the own-project override and notes", async () => {
  const state = fixture();
  state.shared["workstreams.projects"] = { s1: "old" };
  state.run = () => { throw new Error("rename failed"); };
  await assert.rejects(renameWorkstream(space, "new", ["/vault"]), /rename failed/);
  assert.equal(state.shared["workstreams.projects"].s1, "old");
  assert.equal(state.files.get("/vault/a.md"), original("old"));
});
const pr = { number: 7, url: "https://github.com/org/repo/pull/7", headRefName: "saje/change-pr7" };
const locations = [{ repo: "org/repo", root: "/repo", space: "s1", machine: null }];

test("starting a PR agent uses its existing worktree and target space", async () => {
  const state = fixture();
  state.exec = async (program, args, options) => {
    assert.equal(program, "git");
    assert.deepEqual(args, ["worktree", "list", "--porcelain", "-z"]);
    assert.equal(options.cwd, "/repo");
    return { code: 0, stdout: "worktree /worktrees/change\0branch refs/heads/saje/change-pr7\0\0", stderr: "" };
  };
  await startPrAgent(pr, "org/repo", space, locations, null);
  const { name, args } = state.commands[0];
  assert.equal(name, "tab.new");
  assert.deepEqual(args, { space: "s1", name: "pr-7", folder: "/worktrees/change", argv: ["omp"], task: "Work on PR #7 (https://github.com/org/repo/pull/7), branch saje/change-pr7.", focus: true });
});

test("new workstream launches from repo root with worktree instructions", async () => {
  const state = fixture();
  state.exec = async () => ({ code: 0, stdout: "worktree /repo\0branch refs/heads/main\0\0", stderr: "" });
  await startPrAgent(pr, "org/repo", null, locations, "Project: change");
  const { name, args } = state.commands[0];
  assert.equal(name, "space.new");
  assert.equal(args.name, "Project: change");
  assert.equal(args.folder, "/repo");
  assert.equal(args.machine, "");
  assert.match(args.task, /Create its worktree first/);
});


test("dismissing a pending worktree lookup never starts an agent", async () => {
  const state = fixture();
  let release, started, alive = true;
  const waiting = new Promise(resolve => { release = resolve; });
  const running = new Promise(resolve => { started = resolve; });
  state.exec = async () => { started(); await waiting; return { code: 0, stdout: "", stderr: "" }; };
  const operation = startPrAgent(pr, "org/repo", space, locations, null, () => alive);
  await running;
  alive = false;
  release();
  await assert.rejects(operation, /Dialog dismissed/);
  assert.deepEqual(state.commands, []);
});

test("moving and resetting a PR preserves other placements", () => {
  const state = fixture();
  state.shared["workstreams.prs"] = { "org/repo#8": { project: "Other" } };
  const dialog = { p: { repo: "Org/Repo", pr }, close() {} };
  WorkstreamDialog.prototype.placePr.call(dialog, { space: "s1" });
  assert.deepEqual(state.shared["workstreams.prs"], { "org/repo#8": { project: "Other" }, "org/repo#7": { space: "s1" } });
  WorkstreamDialog.prototype.placePr.call(dialog, null);
  assert.deepEqual(state.shared["workstreams.prs"], { "org/repo#8": { project: "Other" } });
});
