import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const modules = {
  "gpui-kit": 'export const div = () => {}',
  "gpui-base": 'export const v_flex = () => {}, h_flex = () => {}, InputState = {}, Input = {}, Scrollbar = {}, v_virtual_list = () => {}, VirtualListScrollHandle = { new: () => ({ release() {} }) }',
  herdr: `
    const state = () => globalThis.__workstreamsTest;
    export const spaces = () => state().spaces;
    export const machines = () => state().machines;
    export const panes = () => state().panes ?? [];
    export const terminals = () => state().terminals ?? [];
    export const focused = () => state().focused ?? null;
    export const home = () => '/home';
    export const shared = key => state().shared[key];
    export const setShared = (key, value) => { state().shared[key] = value; };
    export const run = (name, args) => state().run(name, args);
    export const exec = async (...args) => state().exec ? state().exec(...args) : ({ code: 0, stdout: [...state().files.keys()].join('\\0') + '\\0', stderr: '' });
    export const readTextFile = async path => state().read ? state().read(path) : state().files.get(path) ?? null;
    export const writeTextFile = async (path, text, expected) => state().write(path, text, expected);
    export const closeOverlay = () => {}, openOverlay = spec => { state().overlays.push(spec); return 'overlay'; }, notify = value => state().notifications.push(value), theme = () => ({});
  `,
};
registerHooks({ resolve(specifier, context, next) {
  if (modules[specifier]) return { url: `data:text/javascript,${encodeURIComponent(modules[specifier])}`, shortCircuit: true };
  return next(specifier, context);
} });

const { createWorkstream, linkWorkstream, reconcilePrPlacements, renameAndLinkWorkstream, renameWorkstream, startPrAgent, unlinkWorkstream, WorkstreamDialog } = await import("../mods/workstreams/interactions.js");
const original = name => `---\nherdr_spaces:\n  - ${name}\n---\nbody\n`;
const space = { id: "s1", name: "old", machine: null };

function fixture() {
  const state = {
    spaces: [space], machines: [{ name: null, layout: "ready" }], shared: {},
    files: new Map([["/vault/a.md", original("old")], ["/vault/b.md", original("old")], ["/vault/unrelated.md", original("other")]]),
    commands: [], writes: [], notifications: [], overlays: [],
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

test("linked and unlinked workstreams offer the correct note actions", () => {
  const linked = WorkstreamDialog.prototype.menuItems.call({ menu: "space", p: { note: { file: "a" } } });
  assert.deepEqual(linked.map(item => item.label), ["Open note", "Rename…", "Move to project…", "Change linked note…", "Unlink note", "Close…"]);
  const unlinked = WorkstreamDialog.prototype.menuItems.call({ menu: "space", p: {} });
  assert.deepEqual(unlinked.map(item => item.label), ["Rename…", "Move to project…", "Link to Obsidian note…", "Close…"]);
  const project = WorkstreamDialog.prototype.menuItems.call({ menu: "project", project: { note: { file: "p" } } });
  assert.deepEqual(project.map(item => item.label), ["Open note", "New workstream…"]);
});

test("new projects keep their emoji and moves suggest that emoji in the prefix", () => {
  const state = fixture();
  const dialog = { space, alive: () => true, confirm(view) { this.view = view; }, close() {} };
  WorkstreamDialog.prototype.moveTo.call(dialog, { name: "🧪 FAFO", note: null }, false, { notify() {} });
  assert.deepEqual(state.shared["workstreams.projects"], { s1: "🧪 FAFO" });
  assert.equal(dialog.pendingMove, "🧪 FAFO: old");
  assert.equal(dialog.view, "move-confirm");
});

test("note picker marks and preselects the linked note", async () => {
  fixture();
  const scrolled = [];
  const dialog = {
    p: { note: { path: "/vault/b.md" }, dirs: ["/vault"], vaultRoot: "/vault" },
    alive: () => true, inputFor() { this.input = { value: () => "" }; },
    filtered: WorkstreamDialog.prototype.filtered,
    scroll: { scroll_to_item(index) { scrolled.push(index); } },
  };
  let pending;
  const cx = { notify() {}, timer: { after() {} }, spawn(work) { pending = work(cx); } };
  WorkstreamDialog.prototype.pick.call(dialog, "note", cx);
  await pending;
  assert.equal(dialog.choices[dialog.at].path, "/vault/b.md");
  assert.equal(dialog.choices[dialog.at].label, "b (linked)");
  assert.equal(scrolled.at(-1), dialog.at);
});

test("changing a linked note waits for confirmation before replacing associations", async () => {
  const state = fixture();
  state.files.set("/vault/selected.md", '---\nproject: "[[Project]]"\n---\nbody\n');
  let pending;
  const dialog = {
    busy: false, alive: () => true, view: "picker", pickKind: "note", at: 0, space,
    p: { note: { file: "a", path: "/vault/a.md" }, dirs: ["/vault"], notes: [{ file: "Project", type: "project-index" }] },
    filtered: () => [{ path: "/vault/selected.md" }],
    perform(_cx, work) { pending = work(); return pending; }, confirm(view) { this.view = view; },
  };
  assert.equal(await WorkstreamDialog.prototype.submit.call(dialog, {}), false);
  assert.equal(state.files.get("/vault/a.md"), original("old"));
  assert.equal(state.files.get("/vault/b.md"), original("old"));
  assert.equal(state.files.get("/vault/selected.md"), '---\nproject: "[[Project]]"\n---\nbody\n');
  assert.deepEqual(state.writes, []);
  assert.equal(dialog.view, "link-confirm");
  assert.equal(dialog.pendingLink.suggestion, "Project: old");
  assert.deepEqual(dialog.pendingLink, { path: "/vault/selected.md", suggestion: "Project: old" });
  assert.deepEqual(state.commands, []);
  WorkstreamDialog.prototype.linkChoice.call(dialog, false, {});
  await pending;
  assert.doesNotMatch(state.files.get("/vault/a.md"), /  - old/);
  assert.doesNotMatch(state.files.get("/vault/b.md"), /  - old/);
  assert.match(state.files.get("/vault/selected.md"), /"old"/);
});

test("a failed replacement restores old links", async () => {
  const state = fixture(), write = state.write;
  state.files.set("/vault/selected.md", "---\n---\nbody\n");
  state.write = async function(path, text, expected) {
    if (path === "/vault/selected.md") throw new Error("write failed");
    return write.call(this, path, text, expected);
  };
  await assert.rejects(linkWorkstream(space, "/vault/selected.md", ["/vault"]), /write failed/);
  assert.equal(state.files.get("/vault/a.md"), original("old"));
  assert.equal(state.files.get("/vault/b.md"), original("old"));
});

test("linking refuses a disappeared space before scanning", async () => {
  const state = fixture();
  state.spaces = [];
  state.exec = () => { throw new Error("unexpected scan"); };
  await assert.rejects(linkWorkstream(space, "/vault/a.md", ["/vault"]), /no longer exists/);
  assert.deepEqual(state.writes, []);
});

test("linking rolls back all notes if the space changes during writes", async () => {
  const state = fixture(), write = state.write;
  state.files.set("/vault/selected.md", "---\n---\nbody\n");
  state.write = async function(path, text, expected) {
    await write.call(this, path, text, expected);
    if (this.writes.length === 1) this.spaces = [{ ...space, name: "renamed" }];
  };
  await assert.rejects(linkWorkstream(space, "/vault/selected.md", ["/vault"]), /name changed/);
  assert.equal(state.files.get("/vault/a.md"), original("old"));
  assert.equal(state.files.get("/vault/b.md"), original("old"));
  assert.equal(state.files.get("/vault/selected.md"), "---\n---\nbody\n");
});

test("renaming after note selection changes both in one transaction", async () => {
  const state = fixture();
  state.files.set("/vault/selected.md", '---\nproject: "[[Project]]"\n---\nbody\n');
  state.files.set("/vault/collision.md", original("Project: old"));
  let pending;
  const dialog = {
    busy: false, alive: () => true, view: "picker", pickKind: "note", at: 0, space,
    p: { note: { file: "a", path: "/vault/a.md" }, dirs: ["/vault"], notes: [{ file: "Project", type: "project-index" }] },
    filtered: () => [{ path: "/vault/selected.md" }],
    perform(_cx, work) { pending = work(); return pending; }, confirm(view) { this.view = view; },
  };
  await WorkstreamDialog.prototype.submit.call(dialog, {});
  assert.deepEqual(state.writes, []);
  WorkstreamDialog.prototype.linkChoice.call(dialog, true, {});
  await pending;
  assert.match(state.files.get("/vault/selected.md"), /"Project: old"/);
  assert.doesNotMatch(state.files.get("/vault/a.md"), /  - old/);
  assert.doesNotMatch(state.files.get("/vault/collision.md"), /Project: old/);
  assert.equal(state.commands[0].name, "space.rename");
});

test("unlink asks first and removes the space from every note", async () => {
  const state = fixture();
  const dialog = {
    p: { note: { file: "a" }, dirs: ["/vault"] }, space, alive: () => true, busy: false,
    close() {}, open: WorkstreamDialog.prototype.open, perform(_cx, work) { return work(); },
  };
  WorkstreamDialog.prototype.choose.call(dialog, "unlink", {});
  const [overlay] = state.overlays;
  assert.equal(overlay.kind, "dialog");
  assert.equal(overlay.width, 440);
  assert.equal(overlay.height, 180);
  const confirm = new WorkstreamDialog(overlay.props, { focus_handle: () => ({ focus() {} }) });
  assert.equal(confirm.view, "unlink-confirm");
  dialog.view = confirm.view;
  assert.deepEqual(state.writes, []);
  await WorkstreamDialog.prototype.submit.call(dialog, {});
  assert.doesNotMatch(state.files.get("/vault/a.md"), /  - old/);
  assert.doesNotMatch(state.files.get("/vault/b.md"), /  - old/);
  assert.equal(state.files.get("/vault/unrelated.md"), original("other"));
});

test("unlink rolls back earlier notes when a later write fails", async () => {
  const state = fixture(), write = state.write;
  state.write = async function(path, text, expected) {
    if (path === "/vault/b.md") throw new Error("write failed");
    return write.call(this, path, text, expected);
  };
  await assert.rejects(unlinkWorkstream(space, ["/vault"]), /write failed/);
  assert.equal(state.files.get("/vault/a.md"), original("old"));
  assert.equal(state.files.get("/vault/b.md"), original("old"));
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

test("missing branch worktree starts from the main checkout, not the current linked checkout", async () => {
  const state = fixture();
  state.exec = async (_program, _args, options) => {
    assert.equal(options.cwd, "/worktrees/sibling");
    return { code: 0, stdout: "worktree /repo\0branch refs/heads/main\0\0worktree /worktrees/sibling\0branch refs/heads/sibling\0\0", stderr: "" };
  };
  await startPrAgent(pr, "org/repo", space, [{ ...locations[0], root: "/worktrees/sibling" }], null);
  assert.equal(state.commands[0].args.folder, "/repo");
  assert.match(state.commands[0].args.task, /Create its worktree first/);
});

test("starting a project PR creates no note link and replaces its pin with the new space", async () => {
  const state = fixture();
  state.shared["workstreams.prs"] = { "org/repo#7": { project: "Project" }, "org/repo#8": { project: "Other" } };
  state.exec = async () => ({ code: 0, stdout: "worktree /repo\0branch refs/heads/main\0\0", stderr: "" });
  state.run = function(name, args) {
    this.commands.push({ name, args });
    this.spaces.push({ id: "new", name: args.name, machine: null });
  };
  await startPrAgent(pr, "org/repo", null, locations, "Project: change", () => true, { name: "Project", note: { path: "/vault/a.md" } });
  assert.deepEqual(state.writes, []);
  assert.deepEqual(state.shared["workstreams.prs"], { "org/repo#7": { space: "new" }, "org/repo#8": { project: "Other" } });
  assert.deepEqual(state.shared["workstreams.pendingPrs"], {});
});

test("project PR placement waits for the created space and preserves later manual moves", async () => {
  const state = fixture();
  state.shared["workstreams.prs"] = { "org/repo#7": { project: "Project" } };
  state.exec = async () => ({ code: 0, stdout: "worktree /repo\0branch refs/heads/main\0\0", stderr: "" });
  await startPrAgent(pr, "org/repo", null, locations, "Project: change", () => true, { name: "Project" });
  assert.deepEqual(state.shared["workstreams.prs"]["org/repo#7"], { project: "Project" });
  state.spaces.push({ id: "new", name: "Project: change", machine: null });
  reconcilePrPlacements(state.spaces);
  assert.deepEqual(state.shared["workstreams.prs"]["org/repo#7"], { space: "new" });

  state.shared["workstreams.prs"]["org/repo#7"] = { project: "Project" };
  await startPrAgent(pr, "org/repo", null, locations, "Project: another", () => true, { name: "Project" });
  state.shared["workstreams.prs"]["org/repo#7"] = { project: "Other" };
  state.spaces.push({ id: "later", name: "Project: another", machine: null });
  reconcilePrPlacements(state.spaces);
  assert.deepEqual(state.shared["workstreams.prs"]["org/repo#7"], { project: "Other" });
});

test("unavailable local layout rejects new PR agents before and after worktree lookup", async () => {
  const state = fixture();
  state.machines[0].layout = "unavailable";
  await assert.rejects(startPrAgent(pr, "org/repo", null, locations, "Project: change"), /local machine layout is not ready/);
  state.machines[0].layout = "ready";
  state.exec = async () => { state.machines[0].layout = "unavailable"; return { code: 0, stdout: "", stderr: "" }; };
  await assert.rejects(startPrAgent(pr, "org/repo", null, locations, "Project: change"), /local machine layout is not ready/);
  assert.deepEqual(state.commands, []);
  assert.deepEqual(state.writes, []);
});

test("a still-loading project PR fails before opening the workstream prompt", () => {
  const state = fixture();
  let opened = false;
  const dialog = { p: { pr: { number: 7, url: pr.url } }, space: null, open() { opened = true; } };
  WorkstreamDialog.prototype.choose.call(dialog, "start-pr", {});
  assert.equal(opened, false);
  assert.match(state.notifications[0].body, /branch details aren't available/);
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
