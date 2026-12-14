import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const modules = {
  "gpui-kit": 'export const div = () => {}',
  "gpui-base": 'export const v_flex = () => {}, h_flex = () => {}, InputState = {}, Input = {}, Scrollbar = {}, v_virtual_list = () => {}, VirtualListScrollHandle = { new: () => ({ release() {} }) }',
  herdr: `
    const state = () => globalThis.__workstreamsTest;
    export const layoutOptions = () => ({});
    export const agents = () => state().agents ?? [];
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

const { createProject, createWorkstream, deleteProject, deleteWorkstream, linkWorkstream, markAgentsDone, pendingRenames, processDeleteRequests, reconcilePendingProjects, reconcilePrPlacements, rememberWorkstreams, renameAndLinkWorkstream, renameWorkstream, startPrAgent, unlinkWorkstream, WorkstreamDialog } = await import("../mods/workstreams/interactions.js");
const { groupSpaces, parseNote, spaceTree, workstreamKey } = await import("../mods/workstreams/registry.js");
const { ackToken } = await import("../mods/workstreams/glance.js");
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

test("deleting a note-only project unlinks its PRs and preserves all other bytes", async () => {
  const state = fixture(), path = '/vault/Project.md';
  const text = '\uFEFF---\r\ntype: project-index\r\n# keep\r\nherdr_links:\r\n  - https://github.com/a/b/pull/1\r\nother: value\r\n---\r\nBody\r\n';
  state.spaces = [];
  state.files = new Map([[path, text]]);
  const notes = [parseNote(path, text, true)];
  assert.deepEqual(await deleteProject('Project', ['/vault'], notes), { ok: true, deleted: [], tabsClosed: 0 });
  assert.equal(state.files.get(path), '\uFEFF---\r\ntype: project-index\r\n# keep\r\nother: value\r\n---\r\nBody\r\n');
  assert.deepEqual(state.commands, []);
});

test("deleting a project removes stale spaces and only the three project fields", async () => {
  const state = fixture(), path = '/vault/Project.md';
  const text = '---\ntype: project-index\nherdr_spaces:\n  - missing\n# keep\nother: value\n---\nbody\nherdr_spaces: body\n';
  state.spaces = [];
  state.files = new Map([[path, text]]);
  await deleteProject('Project', ['/vault'], [parseNote(path, text, true)]);
  assert.equal(state.files.get(path), '---\ntype: project-index\n# keep\nother: value\n---\nbody\nherdr_spaces: body\n');
});

test("deleting a project closes both machines and unlinks only deleted names", async () => {
  const state = fixture(), projectPath = '/vault/Project.md', taskPath = '/vault/task.md';
  const project = '---\ntype: project-index\nherdr_prefix: P\nherdr_spaces: ["P: local", "P: vanished"]\nherdr_links: [https://github.com/a/b/pull/1]\nother: yes\n---\nproject body\n';
  const task = '---\nherdr_spaces:\n  - "P: local"\n  - "P: remote"\n  - keep\nother: yes\n---\ntask body\n';
  state.files = new Map([[projectPath, project], [taskPath, task]]);
  state.spaces = [{ id: 'a', name: 'P: local', machine: null, tabs: [{ id: 'a1' }] }, { id: 'ws/b', name: 'P: remote', machine: 'ws', tabs: [{ id: 'b1' }, { id: 'b2' }] }];
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  const notes = [...state.files].map(([path, text]) => parseNote(path, text, true));
  rememberWorkstreams(groupSpaces(state.spaces, notes));
  state.shared['workstreams.known'][JSON.stringify(['ws', 'P: remembered'])] = { name: 'P: remembered', machine: 'ws', project: 'Project' };
  state.shared['workstreams.prs'] = { 'a/b#3': { project: 'Project' }, 'a/b#4': { project: 'Other' } };
  const result = await deleteProject('Project', ['/vault'], notes);
  assert.deepEqual(new Set(result.deleted), new Set(['P: local', 'P: remote', 'P: remembered']));
  assert.equal(result.tabsClosed, 3);
  assert.deepEqual(state.commands.map(command => command.args.id), ['a', 'ws/b']);
  assert.deepEqual(state.shared['workstreams.known'], {});
  assert.equal(state.files.get(projectPath), '---\ntype: project-index\nother: yes\n---\nproject body\n');
  assert.equal(state.files.get(taskPath), '---\nherdr_spaces:\n  - keep\nother: yes\n---\ntask body\n');
  assert.deepEqual(state.shared['workstreams.prs'], { 'a/b#4': { project: 'Other' } });
});

test("project deletion refuses an offline machine before changing anything", async () => {
  const state = fixture();
  state.spaces = [{ id: 'a', name: 'P: local', machine: null, tabs: [] }, { id: 'ws/b', name: 'P: remote', machine: 'ws', tabs: [{ id: 't' }] }];
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  state.spaces.pop();
  state.machines[1].layout = 'unavailable';
  const saved = state.shared['workstreams.known'];
  await assert.rejects(deleteProject('P', ['/vault']), /ws is offline; delete it once it's back/);
  assert.equal(state.shared['workstreams.known'], saved);
  assert.deepEqual(state.commands, []);
  assert.deepEqual(state.writes, []);
});

test("deleting a prefix-only project forgets all of its workstreams", async () => {
  const state = fixture();
  state.spaces = [{ id: 'a', name: 'FAFO: one', machine: null, tabs: [] }, { id: 'b', name: 'FAFO: two', machine: null, tabs: [] }];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  const result = await deleteProject('FAFO', ['/vault']);
  assert.deepEqual(result.deleted, ['FAFO: one', 'FAFO: two']);
  assert.deepEqual(state.commands.map(command => command.args.id), ['a', 'b']);
  assert.deepEqual(state.shared['workstreams.known'], {});
  assert.deepEqual(state.writes, []);
});

test("project requests report success, unknown projects, and offline refusals", async () => {
  const state = fixture(), dir = '/requests', path = '/vault/Project.md';
  const text = '---\ntype: project-index\nherdr_links: [https://github.com/a/b/pull/1]\n---\nbody\n';
  state.spaces = [];
  state.machines.push({ name: 'ws', layout: 'unavailable' });
  state.shared['workstreams.known'] = { [JSON.stringify(['ws', 'Remote: a'])]: { name: 'Remote: a', machine: 'ws', project: 'Remote', spaceId: 'ws/a' } };
  state.files = new Map([[path, text], ...[['one', 'Project'], ['two', 'missing'], ['three', 'Remote']].map(([id, name]) => [`${dir}/${id}.request.json`, JSON.stringify({ id, name, machine: null, kind: 'project', at: 1000 })])]);
  state.write = async (path, text, expected) => { assert.equal(state.files.get(path) ?? null, expected); state.files.set(path, text); };
  await processDeleteRequests(dir, [parseNote(path, text, true)], 1000, ['/vault']);
  assert.equal(JSON.parse(state.files.get(`${dir}/one.result.json`)).ok, true);
  assert.match(JSON.parse(state.files.get(`${dir}/two.result.json`)).error, /Unknown project/);
  assert.match(JSON.parse(state.files.get(`${dir}/three.result.json`)).error, /ws is offline/);
  assert.equal(state.files.get(path), '---\ntype: project-index\n---\nbody\n');
});

test("a withdrawn project request cannot delete after its note scan", async () => {
  const state = fixture(), dir = '/requests', path = '/vault/Project.md', requestPath = `${dir}/one.request.json`;
  const text = '---\ntype: project-index\nherdr_links: [https://github.com/a/b/pull/1]\n---\nbody\n';
  state.spaces = [];
  state.files = new Map([[path, text], [requestPath, JSON.stringify({ id: 'one', name: 'Project', machine: null, kind: 'project', at: 1000 })]]);
  let reads = 0;
  state.read = async path => path === requestPath && ++reads === 3 ? null : state.files.get(path) ?? null;
  await processDeleteRequests(dir, [parseNote(path, text, true)], 1000, ['/vault']);
  assert.equal(state.files.get(path), text);
  assert.equal(state.files.has(`${dir}/one.result.json`), false);
  assert.deepEqual(state.commands, []);
});

test("project deletion preserves a note for a same-named workstream in another project", async () => {
  const state = fixture(), path = '/vault/shared.md', text = original('P: same');
  state.files = new Map([[path, text]]);
  state.spaces = [{ id: 'a', name: 'P: same', machine: null, tabs: [] }, { id: 'b', name: 'P: same', machine: null, tabs: [] }];
  state.shared['workstreams.projects'] = { a: 'P', b: 'Q' };
  const notes = [parseNote(path, text, true)];
  rememberWorkstreams(groupSpaces(state.spaces, notes, state.shared['workstreams.projects']));
  await deleteProject('P', ['/vault'], notes);
  assert.deepEqual(state.commands.map(command => command.args.id), ['a']);
  assert.equal(state.files.get(path), text);
});

test("a missing project note is rejected before closing its workstreams", async () => {
  const state = fixture(), path = '/vault/missing.md';
  const note = parseNote(path, '---\ntype: project-index\nherdr_prefix: P\n---\n', true);
  state.spaces = [{ id: 'a', name: 'P: a', machine: null, tabs: [] }];
  rememberWorkstreams(groupSpaces(state.spaces, [note]));
  await assert.rejects(deleteProject('missing', ['/vault'], [note]), /Note not found/);
  assert.deepEqual(state.commands, []);
});

test("a note write failure keeps every tab open and the project retryable", async () => {
  const state = fixture(), path = '/vault/Project.md';
  const text = '---\ntype: project-index\nherdr_prefix: P\n---\nbody\n';
  state.files = new Map([[path, text]]);
  state.spaces = [{ id: 'a', name: 'P: a', machine: null, tabs: [{ id: 't' }] }];
  const notes = [parseNote(path, text, true)];
  rememberWorkstreams(groupSpaces(state.spaces, notes));
  const write = state.write;
  state.write = async () => { throw new Error('disk full'); };
  await assert.rejects(deleteProject('Project', ['/vault'], notes), /disk full/);
  assert.deepEqual(state.commands, []);
  assert.ok(state.shared['workstreams.known'][JSON.stringify([null, 'P: a'])]);
  assert.equal(state.files.get(path), text);
  state.write = write;
  await deleteProject('Project', ['/vault'], notes);
  assert.deepEqual(state.commands.map(command => command.args.id), ['a']);
  assert.equal(state.commands[0].files.get(path), '---\ntype: project-index\n---\nbody\n');
  assert.deepEqual(state.shared['workstreams.known'], {});
});

test("a later note failure rolls back earlier edits without closing tabs", async () => {
  const state = fixture(), projectPath = '/vault/Project.md', taskPath = '/vault/task.md';
  const project = '---\ntype: project-index\nherdr_prefix: P\n---\nbody\n';
  const task = original('P: a');
  state.files = new Map([[projectPath, project], [taskPath, task]]);
  state.spaces = [{ id: 'a', name: 'P: a', machine: null, tabs: [{ id: 't' }] }];
  const notes = [...state.files].map(([path, text]) => parseNote(path, text, true));
  rememberWorkstreams(groupSpaces(state.spaces, notes));
  const write = state.write;
  state.write = async function(path, text, expected) {
    if (path === projectPath) throw new Error('read-only');
    await write.call(this, path, text, expected);
  };
  await assert.rejects(deleteProject('Project', ['/vault'], notes), /read-only/);
  assert.equal(state.files.get(projectPath), project);
  assert.equal(state.files.get(taskPath), task);
  assert.deepEqual(state.commands, []);
});

test("unsupported multiline workstream notes never close project tabs", async () => {
  const state = fixture(), path = '/vault/task.md';
  const text = '---\nherdr_spaces:\n  - "P: a"\n  - |\n    continued\n---\nbody\n';
  state.files = new Map([[path, text]]);
  state.spaces = [{ id: 'a', name: 'P: a', machine: null, tabs: [{ id: 't' }] }, { id: 'b', name: 'P: b', machine: null, tabs: [] }];
  const notes = [parseNote(path, text, true)];
  rememberWorkstreams(groupSpaces(state.spaces, notes));
  await assert.rejects(deleteProject('P', ['/vault'], notes), /Cannot edit multiline herdr_spaces/);
  assert.equal(state.files.get(path), text);
  assert.deepEqual(state.commands, []);
});

test("a machine going offline during note edits rolls them back without closing tabs", async () => {
  const state = fixture(), path = '/vault/Project.md';
  const text = '---\ntype: project-index\nherdr_prefix: P\n---\nbody\n';
  state.files = new Map([[path, text]]);
  state.spaces = [{ id: 'a', name: 'P: local', machine: null, tabs: [] }, { id: 'ws/b', name: 'P: remote', machine: 'ws', tabs: [{ id: 't' }] }];
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  const notes = [parseNote(path, text, true)];
  rememberWorkstreams(groupSpaces(state.spaces, notes));
  const write = state.write;
  state.write = async function(path, next, expected) {
    await write.call(this, path, next, expected);
    if (next !== text) { this.spaces.pop(); this.machines[1].layout = 'unavailable'; }
  };
  await assert.rejects(deleteProject('Project', ['/vault'], notes), /ws is offline/);
  assert.equal(state.files.get(path), text);
  assert.deepEqual(state.commands, []);
});

test("project membership changing during note edits rolls them back before closing", async () => {
  const state = fixture(), path = '/vault/Project.md';
  const text = '---\ntype: project-index\nherdr_prefix: P\n---\nbody\n';
  state.files = new Map([[path, text]]);
  state.spaces = [{ id: 'a', name: 'P: a', machine: null, tabs: [] }];
  const notes = [parseNote(path, text, true)];
  rememberWorkstreams(groupSpaces(state.spaces, notes));
  const write = state.write;
  state.write = async function(path, next, expected) {
    await write.call(this, path, next, expected);
    if (next !== text) this.spaces.push({ id: 'b', name: 'P: b', machine: null, tabs: [] });
  };
  await assert.rejects(deleteProject('Project', ['/vault'], notes), /project changed/);
  assert.equal(state.files.get(path), text);
  assert.deepEqual(state.commands, []);
});

test("a machine going offline during the note scan refuses project deletion", async () => {
  const state = fixture();
  const remote = { id: 'ws/a', name: 'P: remote', machine: 'ws', tabs: [{ id: 't' }] };
  state.spaces = [{ id: 'a', name: 'P: local', machine: null, tabs: [] }, remote];
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  let release, started;
  const scanning = new Promise(resolve => { started = resolve; });
  const paused = new Promise(resolve => { release = resolve; });
  state.exec = async () => { started(); await paused; return { code: 1, stdout: '', stderr: '' }; };
  const deletion = deleteProject('P', ['/vault']);
  await scanning;
  state.spaces.pop();
  state.machines[1].layout = 'unavailable';
  release();
  await assert.rejects(deletion, /ws is offline; delete it once it's back/);
  assert.deepEqual(state.commands, []);
  assert.ok(state.shared['workstreams.known'][JSON.stringify(['ws', 'P: remote'])]);
});

test("delete selects the root by machine and leaves a same-named sibling", () => {
  const state = fixture();
  state.spaces = [
    { id: 'p', name: 'P', machine: null, tabs: [] },
    { id: 'a', name: 'P: a', machine: null, tabs: [{ id: 'a1' }, { id: 'a2' }] },
    { id: 'b', name: 'P: a: b', machine: null, tabs: [{ id: 'b1' }] },
    { id: 'other', name: 'P: other', machine: null, tabs: [] },
    { id: 'remote', name: 'P: a', machine: 'ws', tabs: [] },
  ];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  assert.deepEqual(deleteWorkstream('P: a', null), { ok: true, deleted: ['P: a', 'P: a: b'], tabsClosed: 3 });
  assert.deepEqual(state.commands.map(({ name, args }) => ({ name, args })), [
    { name: 'space.close', args: { id: 'a', confirmed: true } }, { name: 'space.close', args: { id: 'b', confirmed: true } },
  ]);
  assert.deepEqual(Object.values(state.shared['workstreams.known']).map(item => [item.name, item.machine]), [['P', null], ['P: other', null], ['P: a', 'ws']]);
  assert.throws(() => deleteWorkstream('P: missing', null), /Unknown workstream/);
});

test("delete closes and forgets a visible subtree across machines", () => {
  const state = fixture();
  state.spaces = [
    { id: 'p', name: 'P', machine: null },
    { id: 'a', name: 'P: a', machine: null, tabs: [{ id: 'a1' }] },
    { id: 'ws/b', name: 'P: a: b', machine: 'ws', tabs: [{ id: 'ws/t1' }, { id: 'ws/t2' }] },
    { id: 'other', name: 'P: other', machine: null, tabs: [] },
  ];
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  state.shared['workstreams.known'][JSON.stringify(['ws', 'P: a'])] = { name: 'P: a', machine: 'ws', project: 'P' };
  assert.deepEqual(deleteWorkstream('P: a', null), { ok: true, deleted: ['P: a', 'P: a: b'], tabsClosed: 3 });
  assert.deepEqual(state.commands.map(command => command.args.id), ['a', 'ws/b']);
  assert.deepEqual(Object.values(state.shared['workstreams.known']).map(item => item.name), ['P', 'P: other']);
});

test("deleting a laptop parent leaves a real remote namesake and its child", () => {
  const state = fixture();
  state.spaces = [
    { id: 'p', name: 'P', machine: null },
    { id: 'a', name: 'P: a', machine: null },
    { id: 'ws/a', name: 'P: a', machine: 'ws' },
    { id: 'ws/b', name: 'P: a: b', machine: 'ws' },
  ];
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  assert.deepEqual(deleteWorkstream('P: a', null), { ok: true, deleted: ['P: a'], tabsClosed: 0 });
  assert.deepEqual(state.commands.map(command => command.args.id), ['a']);
  assert.ok(state.shared['workstreams.known'][JSON.stringify(['ws', 'P: a: b'])]);
});

test("delete rejects an offline descendant before closing anything", () => {
  const state = fixture();
  state.spaces = [{ id: 'a', name: 'P: a', machine: null, tabs: [{ id: 'a1' }] }, { id: 'ws/b', name: 'P: a: b', machine: 'ws', tabs: [{ id: 'ws/t' }] }];
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  state.spaces = [state.spaces[0]];
  state.machines[1].layout = 'unavailable';
  const saved = state.shared['workstreams.known'];
  assert.throws(() => deleteWorkstream('P: a', null), /ws is offline; delete it once it's back/);
  assert.equal(state.shared['workstreams.known'], saved);
  assert.deepEqual(state.commands, []);
});

test("an offline descendant without a space does not block deleting its laptop parent", () => {
  const state = fixture();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: a', machine: null }];
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'unavailable' }];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  state.shared['workstreams.known'][JSON.stringify(['ws', 'P: a: empty'])] = { name: 'P: a: empty', machine: 'ws', project: 'P' };
  assert.deepEqual(deleteWorkstream('P: a', null), { ok: true, deleted: ['P: a', 'P: a: empty'], tabsClosed: 0 });
  assert.deepEqual(state.commands.map(command => command.args.id), ['a']);
  assert.equal(state.shared['workstreams.known'][JSON.stringify(['ws', 'P: a: empty'])], undefined);
});

test("deleting a duplicate-name workstream closes all of its spaces", () => {
  const state = fixture();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: same', machine: null, tabs: [{ id: 'a1' }] }, { id: 'b', name: 'P: same', machine: null, tabs: [{ id: 'b1' }, { id: 'b2' }] }];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  assert.deepEqual(deleteWorkstream('P: same', null), { ok: true, deleted: ['P: same'], tabsClosed: 3 });
  assert.deepEqual(state.commands.map(command => command.args.id), ['a', 'b']);
  assert.equal(state.shared['workstreams.known'][JSON.stringify([null, 'P: same'])], undefined);
});

test("delete request writes a result once and unknown names fail", async () => {
  const state = fixture(), dir = '/requests';
  state.spaces = [{ id: 'p', name: 'P', machine: null, tabs: [] }, { id: 'a', name: 'P: a', machine: null, tabs: [{ id: 't' }] }];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  state.files = new Map([
    [`${dir}/one.request.json`, JSON.stringify({ id: 'one', name: 'P: a', machine: null, at: 1000 })],
    [`${dir}/two.request.json`, JSON.stringify({ id: 'two', name: 'missing', machine: null, at: 1000 })],
    [`${dir}/stale.request.json`, JSON.stringify({ id: 'stale', name: 'P', machine: null, at: -60000 })],
  ]);
  state.write = async (path, text, expected) => { assert.equal(state.files.get(path) ?? null, expected); state.files.set(path, text); };
  await processDeleteRequests(dir, [], 1000);
  assert.deepEqual(JSON.parse(state.files.get(`${dir}/one.result.json`)), { ok: true, deleted: ['P: a'], tabsClosed: 1 });
  assert.match(JSON.parse(state.files.get(`${dir}/two.result.json`)).error, /Unknown workstream/);
  assert.equal(state.files.has(`${dir}/stale.result.json`), false);
  await processDeleteRequests(dir, [], 1000);
  assert.equal(state.commands.length, 1);
  state.files.delete(`${dir}/one.result.json`);
  await processDeleteRequests(dir, [], 1000);
  assert.deepEqual(JSON.parse(state.files.get(`${dir}/one.result.json`)), { ok: true, deleted: ['P: a'], tabsClosed: 1 });
  assert.equal(state.commands.length, 1);
});

test("offline deletion refuses a remembered space and its parent without changing either", () => {
  const state = fixture(), remote = { id: 'ws/a', name: 'P: parent: child', machine: 'ws', tabs: [{ id: 'ws/t' }] };
  state.spaces = [{ id: 'p', name: 'P', machine: null }, remote];
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  state.spaces = [state.spaces[0]];
  state.machines[1].layout = 'unavailable';
  const saved = state.shared['workstreams.known'];
  for (const name of ['P: parent', 'P: parent: child']) assert.throws(() => deleteWorkstream(name, 'ws'), /ws is offline; delete it once it's back/);
  assert.equal(state.shared['workstreams.known'], saved);
  assert.deepEqual(state.commands, []);
  state.machines[1].layout = 'ready';
  state.spaces.push(remote);
  assert.deepEqual(deleteWorkstream('P: parent', 'ws'), { ok: true, deleted: ['P: parent', 'P: parent: child'], tabsClosed: 1 });
  assert.deepEqual(state.commands.map(command => command.args.id), ['ws/a']);
});

test("an offline derived workstream with no remembered spaces can be deleted", () => {
  const state = fixture(), remote = { id: 'ws/a', name: 'P: empty: child', machine: 'ws', tabs: [] };
  state.spaces = [{ id: 'p', name: 'P', machine: null }, remote];
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  deleteWorkstream('P: empty: child', 'ws');
  state.commands = [];
  state.spaces = [state.spaces[0]];
  state.machines[1].layout = 'unavailable';
  assert.equal(state.shared['workstreams.known'][JSON.stringify(['ws', 'P: empty'])].spaceId, undefined);
  assert.deepEqual(deleteWorkstream('P: empty', 'ws'), { ok: true, deleted: ['P: empty'], tabsClosed: 0 });
  assert.deepEqual(state.commands, []);
});

test("a ready remote with no listed spaces keeps its id and refuses offline deletion", () => {
  const state = fixture();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'ws/a', name: 'P: a', machine: 'ws' }];
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  state.spaces = [state.spaces[0]];
  rememberWorkstreams(groupSpaces(state.spaces, [], {}, {}, state.shared['workstreams.known']));
  assert.equal(state.shared['workstreams.known'][JSON.stringify(['ws', 'P: a'])].spaceId, 'ws/a');
  assert.throws(() => deleteWorkstream('P: a', 'ws'), /ws is offline; delete it once it's back/);
  assert.deepEqual(state.commands, []);
});

test("a space observed closed on a ready local machine has nothing left to close offline", () => {
  const state = fixture();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: a', machine: null }];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  state.spaces = [state.spaces[0]];
  rememberWorkstreams(groupSpaces(state.spaces, [], {}, {}, state.shared['workstreams.known']));
  assert.equal(state.shared['workstreams.known'][JSON.stringify([null, 'P: a'])].spaceId, undefined);
  state.machines[0].layout = 'unavailable';
  assert.equal(deleteWorkstream('P: a', null).ok, true);
  assert.deepEqual(state.commands, []);
});

test("a delete request reports the offline refusal without closing or forgetting", async () => {
  const state = fixture(), dir = '/requests';
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'ws/a', name: 'P: a', machine: 'ws' }];
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  state.spaces = [state.spaces[0]];
  state.machines[1].layout = 'unavailable';
  state.files = new Map([[`${dir}/one.request.json`, JSON.stringify({ id: 'one', name: 'P: a', machine: 'ws', at: 1000 })]]);
  state.write = async (path, text) => state.files.set(path, text);
  await processDeleteRequests(dir, [], 1000);
  assert.deepEqual(JSON.parse(state.files.get(`${dir}/one.result.json`)), { ok: false, error: "ws is offline; delete it once it's back" });
  assert.ok(state.shared['workstreams.known'][JSON.stringify(['ws', 'P: a'])]);
  assert.deepEqual(state.commands, []);
});

test("expired or withdrawn requests do not delete, and one result write race does not block the batch", async () => {
  const state = fixture(), dir = '/requests';
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: a', machine: null }];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  state.files = new Map([
    [`${dir}/old.request.json`, JSON.stringify({ id: 'old', name: 'P: a', machine: null, at: 1 })],
    [`${dir}/withdrawn.request.json`, JSON.stringify({ id: 'withdrawn', name: 'P: a', machine: null, at: 10001 })],
    [`${dir}/one.request.json`, JSON.stringify({ id: 'one', name: 'missing', machine: null, at: 10001 })],
    [`${dir}/two.request.json`, JSON.stringify({ id: 'two', name: 'missing', machine: null, at: 10001 })],
  ]);
  let reads = 0;
  state.read = async path => path.endsWith('/withdrawn.request.json') && ++reads === 2 ? null : state.files.get(path) ?? null;
  state.write = async (path, text) => {
    if (path.endsWith('/one.result.json')) { state.files.set(path, text); throw new Error('already written'); }
    state.files.set(path, text);
  };
  assert.equal(await processDeleteRequests(dir, [], 10001), true);
  assert.equal(state.commands.length, 0);
  assert.equal(state.files.has(`${dir}/old.result.json`), false);
  assert.equal(state.files.has(`${dir}/withdrawn.result.json`), false);
  assert.match(JSON.parse(state.files.get(`${dir}/two.result.json`)).error, /Unknown workstream/);
  assert.deepEqual(state.notifications, []);
});

test("finalized projects stay finalized when spaces reappear during a registry scan", () => {
  const state = fixture();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: a', machine: null }];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  state.shared['workstreams.known'][JSON.stringify([null, 'P: a'])].project = 'Manually moved';
  state.spaces[1] = { ...state.spaces[1], id: 'replacement' };
  rememberWorkstreams(groupSpaces(state.spaces, [], {}, {}, state.shared['workstreams.known']), new Set(), false);
  const record = state.shared['workstreams.known'][JSON.stringify([null, 'P: a'])];
  assert.equal(record.project, 'Manually moved');
  assert.equal(record.tentative, undefined);
  assert.equal(record.spaceId, 'replacement');
});

function rememberSnapshot(state, notes = []) {
  return rememberWorkstreams(groupSpaces(state.spaces, notes, state.shared['workstreams.projects'], {}, state.shared['workstreams.known'], state.shared['workstreams.taskRoots']));
}

test("an external rename follows the space id and retains project and note", () => {
  const state = fixture(), old = 'P: old', renamed = 'P: new';
  const note = parseNote('/vault/task.md', original(old));
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: old, machine: null }];
  rememberSnapshot(state, [note]);
  state.shared['workstreams.known'][JSON.stringify([null, old])].custom = 'kept';
  state.shared['workstreams.expanded'] = ['space:a'];
  state.spaces[1] = { ...state.spaces[1], name: renamed };
  const known = rememberSnapshot(state, [note]);
  assert.equal(known[JSON.stringify([null, old])], undefined);
  assert.equal(known[JSON.stringify([null, renamed])].spaceId, 'a');
  assert.equal(known[JSON.stringify([null, renamed])].project, 'P');
  assert.equal(known[JSON.stringify([null, renamed])].custom, 'kept');
  assert.deepEqual(state.shared['workstreams.expanded'], ['space:a']);
  const group = groupSpaces(state.spaces, [note], {}, {}, known).find(group => group.name === 'P');
  assert.equal(group.items.find(item => item.space.id === 'a').note, note);
  assert.deepEqual(spaceTree(group).flatMap(function names(node) { return [node.item.space?.name ?? node.item.name, ...node.children.flatMap(names)]; }).sort(), ['P', renamed]);
});

test("two external renames leave only the current workstream", () => {
  const state = fixture();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: first', machine: null }];
  rememberSnapshot(state);
  for (const name of ['P: second', 'P: third']) {
    state.spaces[1] = { ...state.spaces[1], name };
    rememberSnapshot(state);
  }
  assert.deepEqual(Object.values(state.shared['workstreams.known']).map(record => record.name).sort(), ['P', 'P: third']);
});

test("external parent rename moves spaceless children and their saved row state", () => {
  const state = fixture(), old = 'P: old', renamed = 'P: new';
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: old, machine: null }, { id: 'b', name: `${old}: closed`, machine: null }, { id: 'c', name: `${old}: live`, machine: null }];
  rememberSnapshot(state);
  state.spaces = state.spaces.filter(space => space.id !== 'b');
  rememberSnapshot(state);
  const oldRow = workstreamKey({ name: `${old}: closed`, group: 'P', machine: null });
  const newRow = workstreamKey({ name: `${renamed}: closed`, group: 'P', machine: null });
  state.shared['workstreams.collapsed'] = [oldRow];
  state.shared['workstreams.prsCollapsed'] = [oldRow];
  state.shared['workstreams.prsFilter'] = { workstream: oldRow, reveal: true };
  const projectArchive = JSON.stringify(['\u0000project', 'P']);
  state.shared['workstreams.archived'] = { [JSON.stringify([null, old])]: true, [JSON.stringify([null, `${old}: closed`])]: true, [projectArchive]: true };
  state.spaces[1] = { ...state.spaces[1], name: renamed };
  const known = rememberSnapshot(state);
  assert.ok(known[JSON.stringify([null, `${renamed}: closed`])].hadSpace);
  assert.equal(known[JSON.stringify([null, `${old}: closed`])], undefined);
  assert.equal(known[JSON.stringify([null, `${old}: live`])].spaceId, 'c');
  assert.deepEqual(state.shared['workstreams.collapsed'], [newRow]);
  assert.deepEqual(state.shared['workstreams.prsCollapsed'], [newRow]);
  assert.equal(state.shared['workstreams.prsFilter'].workstream, newRow);
  assert.deepEqual(state.shared['workstreams.archived'], { [JSON.stringify([null, renamed])]: true, [JSON.stringify([null, `${renamed}: closed`])]: true, [projectArchive]: true });
});

test("empty derived parents are forgotten but real closed parents remain", () => {
  const state = fixture();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: phantom: child', machine: null }, { id: 'b', name: 'P: real', machine: null }, { id: 'c', name: 'P: real: child', machine: null }];
  rememberSnapshot(state);
  deleteWorkstream('P: phantom: child', null);
  deleteWorkstream('P: real: child', null);
  state.spaces = [state.spaces[0]];
  const known = rememberSnapshot(state);
  assert.equal(known[JSON.stringify([null, 'P: phantom'])], undefined);
  assert.equal(known[JSON.stringify([null, 'P: real'])].spaceId, undefined);
  assert.equal(known[JSON.stringify([null, 'P: real'])].hadSpace, true);
});

test("closed spaces survive another workstream's external rename", () => {
  const state = fixture();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: closed', machine: null }, { id: 'b', name: 'P: old', machine: null }];
  rememberSnapshot(state);
  state.spaces = [state.spaces[0], { ...state.spaces[2], name: 'P: new' }];
  const known = rememberSnapshot(state);
  assert.equal(known[JSON.stringify([null, 'P: closed'])].hadSpace, true);
  assert.equal(known[JSON.stringify([null, 'P: closed'])].spaceId, undefined);
  assert.equal(known[JSON.stringify([null, 'P: old'])], undefined);
});

test("offline workstreams survive another machine's external rename", () => {
  const state = fixture();
  state.machines.push({ name: 'ws', layout: 'ready' });
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: old', machine: null }, { id: 'ws/a', name: 'P: remote', machine: 'ws' }];
  rememberSnapshot(state);
  state.machines[1].layout = 'unavailable';
  state.spaces = [state.spaces[0], { ...state.spaces[1], name: 'P: new' }];
  const known = rememberSnapshot(state);
  assert.equal(known[JSON.stringify(['ws', 'P: remote'])].spaceId, 'ws/a');
  assert.equal(known[JSON.stringify([null, 'P: old'])], undefined);
});

test("a reused name does not take the renamed space's identity or note", () => {
  const state = fixture(), note = parseNote('/vault/task.md', original('P: old'));
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: old', machine: null }];
  rememberSnapshot(state, [note]);
  state.shared['workstreams.known'][JSON.stringify([null, 'P: old'])].custom = 'original';
  state.spaces = [state.spaces[0], { id: 'a', name: 'P: new', machine: null }, { id: 'b', name: 'P: old', machine: null }];
  const known = rememberSnapshot(state, [note]);
  assert.equal(known[JSON.stringify([null, 'P: new'])].custom, 'original');
  assert.equal(known[JSON.stringify([null, 'P: old'])].spaceId, 'b');
  assert.equal(known[JSON.stringify([null, 'P: old'])].custom, undefined);
  const group = groupSpaces(state.spaces, [note], {}, {}, known).find(group => group.name === 'P');
  assert.equal(group.items.find(item => item.space.id === 'a').note, note);
  assert.equal(group.items.find(item => item.space.id === 'b').note, null);
});

test("unlinking an externally renamed workstream removes its original note link", async () => {
  const state = fixture(), path = '/vault/task.md';
  state.files = new Map([[path, original('P: old')]]);
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: old', machine: null }];
  const notes = [parseNote(path, state.files.get(path))];
  rememberSnapshot(state, notes);
  state.spaces[1] = { ...state.spaces[1], name: 'P: new' };
  rememberSnapshot(state, notes);
  await unlinkWorkstream(state.spaces[1], ['/vault'], undefined, notes);
  assert.deepEqual(parseNote(path, state.files.get(path)).spaces, []);
  assert.equal(state.shared['workstreams.known'][JSON.stringify([null, 'P: new'])].noteNames, undefined);
});

test("linking a reused name preserves the renamed space's notes by id", async () => {
  const state = fixture(), first = '/vault/old.md', second = '/vault/also-old.md', selected = '/vault/new.md';
  state.files = new Map([[first, original('P: old')], [second, original('P: old')], [selected, original('unrelated')]]);
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: old', machine: null }];
  const notes = [...state.files].map(([path, text]) => parseNote(path, text));
  rememberSnapshot(state, notes);
  state.spaces[1] = { ...state.spaces[1], name: 'P: renamed' };
  state.spaces.push({ id: 'b', name: 'P: old', machine: null });
  rememberSnapshot(state, notes);
  await linkWorkstream(state.spaces[2], selected, ['/vault'], undefined, notes);
  for (const path of [first, second]) assert.deepEqual(parseNote(path, state.files.get(path)).spaces, ['P: renamed']);
  assert.deepEqual(parseNote(selected, state.files.get(selected)).spaces, ['unrelated', 'P: old']);
  const updated = [...state.files].map(([path, text]) => parseNote(path, text));
  const group = groupSpaces(state.spaces, updated, {}, {}, state.shared['workstreams.known']).find(group => group.name === 'P');
  assert.equal(group.items.find(item => item.space.id === 'a').note.path, first);
  assert.equal(group.items.find(item => item.space.id === 'b').note.path, selected);
});

test("linking a reused name on another machine preserves the original space's note", async () => {
  const state = fixture(), first = '/vault/old.md', selected = '/vault/new.md';
  state.files = new Map([[first, original('P: old')], [selected, original('unrelated')]]);
  state.machines.push({ name: 'ws', layout: 'ready' });
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'ws/a', name: 'P: old', machine: 'ws' }];
  const notes = [...state.files].map(([path, text]) => parseNote(path, text));
  rememberSnapshot(state, notes);
  state.spaces[1] = { ...state.spaces[1], name: 'P: renamed' };
  state.spaces.push({ id: 'b', name: 'P: old', machine: null });
  rememberSnapshot(state, notes);
  await linkWorkstream(state.spaces[2], selected, ['/vault'], undefined, notes);
  assert.deepEqual(parseNote(first, state.files.get(first)).spaces, ['P: renamed']);
  assert.deepEqual(parseNote(selected, state.files.get(selected)).spaces, ['unrelated', 'P: old']);
  const updated = [...state.files].map(([path, text]) => parseNote(path, text));
  const group = groupSpaces(state.spaces, updated, {}, {}, state.shared['workstreams.known']).find(group => group.name === 'P');
  assert.equal(group.items.find(item => item.space.id === 'ws/a').note.path, first);
  assert.equal(group.items.find(item => item.space.id === 'b').note.path, selected);
});

test("unlinking a reused name leaves the renamed space linked", async () => {
  const state = fixture(), path = '/vault/old.md';
  state.files = new Map([[path, original('P: old')]]);
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: old', machine: null }];
  const notes = [parseNote(path, state.files.get(path))];
  rememberSnapshot(state, notes);
  state.spaces[1] = { ...state.spaces[1], name: 'P: renamed' };
  state.spaces.push({ id: 'b', name: 'P: old', machine: null });
  rememberSnapshot(state, notes);
  await unlinkWorkstream(state.spaces[2], ['/vault'], undefined, notes);
  assert.deepEqual(parseNote(path, state.files.get(path)).spaces, ['P: renamed']);
});

test("renaming a reused name leaves the original space's note alone", async () => {
  const state = fixture(), path = '/vault/old.md';
  state.files = new Map([[path, original('P: old')]]);
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: old', machine: null }];
  const notes = [parseNote(path, state.files.get(path))];
  rememberSnapshot(state, notes);
  state.spaces[1] = { ...state.spaces[1], name: 'P: renamed' };
  state.spaces.push({ id: 'b', name: 'P: old', machine: null });
  rememberSnapshot(state, notes);
  await renameWorkstream(state.spaces[2], 'P: other', ['/vault'], undefined, notes);
  assert.deepEqual(parseNote(path, state.files.get(path)).spaces, ['P: renamed']);
});

test("a sidebar rename after an external swap preserves each owner's note", async () => {
  const state = fixture(), first = '/vault/a.md', second = '/vault/b.md', both = '/vault/both.md';
  state.files = new Map([[first, original('P: A')], [second, original('P: B')], [both, '---\nherdr_spaces:\n  - "P: A" # first\n  - "P: B" # second\n---\n']]);
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: A', machine: null }, { id: 'b', name: 'P: B', machine: null }];
  const notes = [...state.files].map(([path, text]) => parseNote(path, text));
  rememberSnapshot(state, notes);
  state.spaces[1] = { ...state.spaces[1], name: 'P: B' };
  state.spaces[2] = { ...state.spaces[2], name: 'P: A' };
  rememberSnapshot(state, notes);
  await renameWorkstream(state.spaces[1], 'P: C', ['/vault'], undefined, notes);
  assert.deepEqual(parseNote(first, state.files.get(first)).spaces, ['P: C']);
  assert.deepEqual(parseNote(second, state.files.get(second)).spaces, ['P: A']);
  assert.equal(state.files.get(both), '---\nherdr_spaces:\n  - "P: C" # first\n  - "P: A" # second\n---\n');
});

test("a subtree rename follows note owners that swapped names externally", async () => {
  const state = fixture(), first = '/vault/a.md', second = '/vault/b.md';
  state.files = new Map([[first, original('P: old: A')], [second, original('P: old: B')]]);
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'parent', name: 'P: old', machine: null }, { id: 'a', name: 'P: old: A', machine: null }, { id: 'b', name: 'P: old: B', machine: null }];
  const notes = [...state.files].map(([path, text]) => parseNote(path, text));
  rememberSnapshot(state, notes);
  state.spaces[2] = { ...state.spaces[2], name: 'P: old: B' };
  state.spaces[3] = { ...state.spaces[3], name: 'P: old: A' };
  rememberSnapshot(state, notes);
  await renameWorkstream(state.spaces[1], 'P: new', ['/vault'], undefined, notes);
  assert.deepEqual(parseNote(first, state.files.get(first)).spaces, ['P: new: B']);
  assert.deepEqual(parseNote(second, state.files.get(second)).spaces, ['P: new: A']);
});

test("a failed link rolls back resolving another space's alias", async () => {
  const state = fixture(), path = '/vault/old.md', selected = '/vault/new.md';
  state.files = new Map([[path, original('P: old')], [selected, original('unrelated')]]);
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: old', machine: null }];
  const notes = [...state.files].map(([file, text]) => parseNote(file, text));
  rememberSnapshot(state, notes);
  state.spaces[1] = { ...state.spaces[1], name: 'P: renamed' };
  state.spaces.push({ id: 'b', name: 'P: old', machine: null });
  rememberSnapshot(state, notes);
  const write = state.write;
  state.write = async function(file, text, expected) {
    if (file === selected) throw new Error('read-only');
    return write.call(this, file, text, expected);
  };
  await assert.rejects(linkWorkstream(state.spaces[2], selected, ['/vault'], undefined, notes), /read-only/);
  assert.equal(state.files.get(path), original('P: old'));
  assert.deepEqual(state.shared['workstreams.known'][JSON.stringify([null, 'P: renamed'])].noteNames, ['P: old']);
});

test("a renamed workstream keeps its project even when the new name looks like a task", () => {
  const state = fixture();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: old', machine: null }];
  rememberSnapshot(state);
  state.spaces[1] = { ...state.spaces[1], name: 'standalone' };
  rememberSnapshot(state);
  const groups = groupSpaces(state.spaces, [], {}, {}, state.shared['workstreams.known']);
  assert.ok(groups.find(group => group.name === 'P').items.some(item => item.space.id === 'a'));
});

test("spaceless descendants on another machine follow the parent, but offline spaces do not", () => {
  const state = fixture();
  state.machines.push({ name: 'ws', layout: 'ready' });
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: old', machine: null }, { id: 'ws/b', name: 'P: old: closed', machine: 'ws' }, { id: 'ws/c', name: 'P: old: offline', machine: 'ws' }];
  rememberSnapshot(state);
  state.spaces = state.spaces.filter(space => space.id !== 'ws/b');
  rememberSnapshot(state);
  state.machines[1].layout = 'unavailable';
  state.spaces = [{ ...state.spaces[0] }, { ...state.spaces[1], name: 'P: new' }];
  const known = rememberSnapshot(state);
  assert.equal(known[JSON.stringify(['ws', 'P: new: closed'])].hadSpace, true);
  assert.equal(known[JSON.stringify(['ws', 'P: old: closed'])], undefined);
  assert.equal(known[JSON.stringify(['ws', 'P: old: offline'])].spaceId, 'ws/c');
});

test("a live workstream can take the name of a derived parent", () => {
  const state = fixture();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: old', machine: null }, { id: 'b', name: 'P: new: child', machine: null }];
  rememberSnapshot(state);
  state.spaces[1] = { ...state.spaces[1], name: 'P: new' };
  const known = rememberSnapshot(state);
  assert.equal(known[JSON.stringify([null, 'P: old'])], undefined);
  assert.equal(known[JSON.stringify([null, 'P: new'])].spaceId, 'a');
  assert.equal(known[JSON.stringify([null, 'P: new: child'])].spaceId, 'b');
});

test("a sidebar rename after an external rename updates the original note", async () => {
  const state = fixture(), path = '/vault/task.md';
  state.files = new Map([[path, original('P: old')]]);
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: old', machine: null }];
  const notes = [parseNote(path, state.files.get(path))];
  rememberSnapshot(state, notes);
  state.spaces[1] = { ...state.spaces[1], name: 'P: external' };
  rememberSnapshot(state, notes);
  await renameWorkstream(state.spaces[1], 'P: sidebar', ['/vault'], undefined, notes);
  assert.deepEqual(parseNote(path, state.files.get(path)).spaces, ['P: sidebar']);
  assert.equal(state.shared['workstreams.known'][JSON.stringify([null, 'P: sidebar'])].noteNames, undefined);
});

test("simultaneously renamed live descendants keep their derived parent", () => {
  const state = fixture();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: old', machine: null }, { id: 'b', name: 'P: old: folder: child', machine: null }];
  rememberSnapshot(state);
  state.spaces[1] = { ...state.spaces[1], name: 'P: new' };
  state.spaces[2] = { ...state.spaces[2], name: 'P: new: folder: child' };
  const known = rememberSnapshot(state);
  assert.equal(known[JSON.stringify([null, 'P: old: folder'])], undefined);
  assert.ok(known[JSON.stringify([null, 'P: new: folder'])]);
  assert.equal(known[JSON.stringify([null, 'P: new: folder: child'])].spaceId, 'b');
});

test("a renamed space never overwrites an unrelated remembered destination", () => {
  const state = fixture();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: old', machine: null }, { id: 'b', name: 'P: used', machine: null }];
  rememberSnapshot(state);
  state.spaces.pop();
  rememberSnapshot(state);
  state.spaces[1] = { ...state.spaces[1], name: 'P: used' };
  let known = rememberSnapshot(state);
  assert.equal(known[JSON.stringify([null, 'P: old'])].spaceId, 'a');
  assert.equal(known[JSON.stringify([null, 'P: used'])].spaceId, undefined);
  assert.equal(known[JSON.stringify([null, 'P: used'])].hadSpace, true);
  const group = groupSpaces(state.spaces, [], {}, {}, known).find(group => group.name === 'P');
  const rows = spaceTree(group).flatMap(function collect(node) { return [node.item, ...node.children.flatMap(collect)]; });
  assert.equal(rows.some(item => (item.space?.name ?? item.name) === 'P: old'), false);
  assert.equal(rows.filter(item => item.space?.id === 'a' && item.space.name === 'P: used').length, 1);
  assert.equal(rows.filter(item => !item.space && item.name === 'P: used').length, 1);
  state.spaces[1] = { ...state.spaces[1], name: 'P: free' };
  known = rememberSnapshot(state);
  assert.equal(known[JSON.stringify([null, 'P: old'])], undefined);
  assert.equal(known[JSON.stringify([null, 'P: free'])].spaceId, 'a');
  assert.equal(known[JSON.stringify([null, 'P: used'])].hadSpace, true);
});

test("a collision-deferred live space records its closure without moving the key", () => {
  const state = fixture(), key = name => JSON.stringify([null, name]);
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: old', machine: null }, { id: 'b', name: 'P: used', machine: null }];
  rememberSnapshot(state);
  state.spaces.pop();
  rememberSnapshot(state);
  state.spaces[1] = { ...state.spaces[1], name: 'P: used' };
  rememberSnapshot(state);
  state.spaces.pop();
  const known = rememberSnapshot(state), closed = known[key('P: old')];
  assert.equal(closed.spaceId, undefined);
  assert.equal(closed.hadSpace, true);
  assert.ok(Number.isFinite(closed.closedAt));
  assert.equal(known[key('P: used')].hadSpace, true);
  assert.equal(rememberSnapshot(state)[key('P: old')].closedAt, closed.closedAt);
  deleteWorkstream('P: used', null);
  const moved = rememberSnapshot(state)[key('P: used')];
  assert.equal(moved.spaceId, undefined);
  assert.equal(moved.closedAt, closed.closedAt);
});

test("deferred children across machines wait for their parent and follow its final outcome", () => {
  const key = (machine, name) => JSON.stringify([machine, name]);
  for (const finalName of ['P: old', 'P: free', null]) {
    const state = fixture();
    state.machines.push({ name: 'ws', layout: 'ready' });
    state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: old', machine: null }, { id: 'b', name: 'P: used', machine: null }, { id: 'c', name: 'P: old: local', machine: null }, { id: 'ws/d', name: 'P: old: remote', machine: 'ws' }, { id: 'ws/e', name: 'P: anchor', machine: 'ws' }];
    rememberSnapshot(state);
    state.spaces = state.spaces.filter(space => !['b', 'c', 'ws/d'].includes(space.id));
    rememberSnapshot(state);
    state.spaces[1] = { ...state.spaces[1], name: 'P: used' };
    rememberSnapshot(state);
    let known = rememberSnapshot(state);
    for (const [machine, suffix] of [[null, 'local'], ['ws', 'remote']]) {
      assert.equal(known[key(machine, `P: old: ${suffix}`)].hadSpace, true);
      assert.equal(known[key(machine, `P: used: ${suffix}`)], undefined);
    }
    if (finalName === null) {
      state.spaces = state.spaces.filter(space => space.id !== 'a');
      rememberSnapshot(state);
      deleteWorkstream('P: used', null);
    } else state.spaces[1] = { ...state.spaces[1], name: finalName };
    known = rememberSnapshot(state);
    const expected = finalName ?? 'P: used';
    for (const [machine, suffix] of [[null, 'local'], ['ws', 'remote']]) {
      assert.equal(known[key(machine, `${expected}: ${suffix}`)].hadSpace, true);
      assert.equal(known[key(machine, `${expected}: ${suffix}`)].deferredParent, undefined);
      if (expected !== 'P: old') assert.equal(known[key(machine, `P: old: ${suffix}`)], undefined);
    }
  }
});

test("a deferred closed child follows its renamed parent when the conflict is deleted", () => {
  const state = fixture(), old = 'P: old: child', dest = 'P: new: child';
  const key = name => JSON.stringify([null, name]);
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: old', machine: null }, { id: 'b', name: old, machine: null }, { id: 'c', name: dest, machine: null }];
  rememberSnapshot(state);
  state.spaces = state.spaces.filter(space => space.id !== 'b' && space.id !== 'c');
  let known = rememberSnapshot(state), closedAt = known[key(old)].closedAt;
  const oldRow = workstreamKey({ name: old, group: 'P', machine: null });
  const newRow = workstreamKey({ name: dest, group: 'P', machine: null });
  state.shared['workstreams.expanded'] = [oldRow];
  state.spaces[1] = { ...state.spaces[1], name: 'P: new' };
  known = rememberSnapshot(state);
  assert.equal(known[key('P: old')], undefined);
  assert.equal(known[key(old)].closedAt, closedAt);
  deleteWorkstream(dest, null);
  known = rememberSnapshot(state);
  assert.equal(known[key(old)], undefined);
  assert.equal(known[key(dest)].closedAt, closedAt);
  assert.equal(known[key(dest)].hadSpace, true);
  assert.deepEqual(state.shared['workstreams.expanded'], [newRow]);
});

test("a deferred child tracks subsequent parent renames and keeps its timestamp", () => {
  const state = fixture(), key = name => JSON.stringify([null, name]);
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: old', machine: null }, { id: 'b', name: 'P: old: child', machine: null }, { id: 'c', name: 'P: new: child', machine: null }];
  rememberSnapshot(state);
  state.spaces = state.spaces.filter(space => !['b', 'c'].includes(space.id));
  const closedAt = rememberSnapshot(state)[key('P: old: child')].closedAt;
  state.spaces[1] = { ...state.spaces[1], name: 'P: new' };
  rememberSnapshot(state);
  state.spaces[1] = { ...state.spaces[1], name: 'P: newer' };
  let known = rememberSnapshot(state);
  assert.equal(known[key('P: old: child')].closedAt, closedAt);
  deleteWorkstream('P: new: child', null);
  known = rememberSnapshot(state);
  assert.equal(known[key('P: old: child')], undefined);
  assert.equal(known[key('P: newer: child')].closedAt, closedAt);
  assert.equal(known[key('P: new: child')], undefined);
});

test("a deferred live rename is cancelled when the space returns to its old name", () => {
  const state = fixture(), key = name => JSON.stringify([null, name]);
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: old', machine: null }, { id: 'b', name: 'P: used', machine: null }];
  rememberSnapshot(state);
  state.spaces.pop();
  rememberSnapshot(state);
  state.spaces[1] = { ...state.spaces[1], name: 'P: used' };
  rememberSnapshot(state);
  state.spaces[1] = { ...state.spaces[1], name: 'P: old' };
  rememberSnapshot(state);
  deleteWorkstream('P: used', null);
  const known = rememberSnapshot(state);
  assert.equal(known[key('P: old')].spaceId, 'a');
  assert.equal(known[key('P: used')], undefined);
});

test("deleting a colliding live rename also forgets its hidden original identity", () => {
  const state = fixture(), key = name => JSON.stringify([null, name]);
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: old', machine: null }, { id: 'b', name: 'P: used', machine: null }];
  rememberSnapshot(state);
  state.spaces.pop();
  rememberSnapshot(state);
  state.spaces[1] = { ...state.spaces[1], name: 'P: used' };
  rememberSnapshot(state);
  deleteWorkstream('P: used', null);
  assert.equal(state.shared['workstreams.known'][key('P: old')], undefined);
  assert.equal(state.shared['workstreams.known'][key('P: used')], undefined);
  state.spaces = [state.spaces[0]];
  const known = rememberSnapshot(state);
  assert.equal(known[key('P: old')], undefined);
  assert.equal(known[key('P: used')], undefined);
  assert.deepEqual(state.commands.filter(command => command.name === 'space.close').map(command => command.args.id), ['a']);
});

test("remembered renames use both a project's prefix and main-space name", async () => {
  const state = fixture();
  const main = { id: 'p', name: 'Account Pooling', machine: null };
  state.spaces = [main, { id: 'a', name: 'Account Pooling: direct', machine: null }, { id: 'b', name: 'Pool: child', machine: null }];
  state.files = new Map([['/vault/project.md', '---\ntype: project-index\nherdr_prefix: Pool\n---\n']]);
  const note = { path: '/vault/project.md', file: '🎱 Account Pooling', type: 'project-index', prefix: 'Pool', spaces: [], links: [] };
  rememberWorkstreams(groupSpaces(state.spaces, [note], { a: '🎱 Account Pooling' }));
  state.shared['workstreams.projects'] = { a: '🎱 Account Pooling' };
  await renameWorkstream(main, 'New Pool', ['/vault'], undefined, [note]);
  const names = Object.values(state.shared['workstreams.known']).map(record => record.name);
  assert.ok(names.includes('New Pool: direct'));
  assert.ok(!names.includes('Account Pooling: direct'));
});

test("renaming a closed project main moves its records and project overrides", async () => {
  const state = fixture();
  state.files.clear();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'c', name: 'P: child', machine: null }, { id: 'x', name: 'External', machine: null }];
  state.shared['workstreams.projects'] = { p: 'P', c: 'P', x: 'P' };
  rememberWorkstreams(groupSpaces(state.spaces, [], state.shared['workstreams.projects']));
  state.spaces.shift();
  await renameWorkstream({ name: 'P', group: 'P', machine: null, withoutSpace: true }, 'Q', ['/vault']);
  const known = state.shared['workstreams.known'];
  assert.deepEqual(Object.values(known).map(({ name, project }) => [name, project]).sort(), [['External', 'Q'], ['Q', 'Q'], ['Q: child', 'Q']]);
  assert.deepEqual(state.shared['workstreams.projects'], { p: 'P', c: 'Q', x: 'Q' });
  assert.deepEqual(state.commands.map(({ name, args }) => ({ name, args })), [{ name: 'space.rename', args: { id: 'c', name: 'Q: child' } }]);
  assert.equal(state.shared['workstreams.promoted'], undefined);
  const renamed = [{ id: 'c', name: 'Q: child', machine: null }, { id: 'x', name: 'External', machine: null }];
  assert.deepEqual(groupSpaces(renamed, [], state.shared['workstreams.projects'], {}, known).map(group => group.name), ['Q']);
});

test("renaming a closed project main updates its project note prefix", async () => {
  const state = fixture();
  state.spaces = [{ id: 'p', name: 'Account Pooling', machine: null }, { id: 'c', name: 'Pool: fallback', machine: null }];
  state.files = new Map([['/vault/project.md', '---\ntype: project-index\nherdr_prefix: Pool\n---\n']]);
  const note = { path: '/vault/project.md', file: '🎱 Account Pooling', type: 'project-index', prefix: 'Pool', spaces: [], links: [] };
  rememberWorkstreams(groupSpaces(state.spaces, [note]));
  state.spaces.shift();
  await renameWorkstream({ name: 'Account Pooling', group: '🎱 Account Pooling', machine: null, withoutSpace: true }, 'New Pool', ['/vault'], undefined, [note]);
  assert.match(state.files.get('/vault/project.md'), /herdr_prefix: "New Pool"/);
  assert.deepEqual(state.commands.map(command => command.args.name), ['New Pool: fallback']);
  const known = state.shared['workstreams.known'];
  assert.equal(known[JSON.stringify([null, 'New Pool'])].project, '🎱 Account Pooling');
  assert.equal(known[JSON.stringify([null, 'New Pool: fallback'])].project, '🎱 Account Pooling');
  assert.equal(state.shared['workstreams.promoted'], undefined);
});

test("a remembered spaceless rename rolls back if a live space appears during note writes", async () => {
  const state = fixture(), missing = { name: 'P: parent', group: 'P', machine: null, withoutSpace: true };
  state.spaces = [{ id: 'c', name: 'P: parent: child', machine: null }];
  state.files = new Map([['/vault/parent.md', original(missing.name)]]);
  rememberWorkstreams(groupSpaces(state.spaces, []));
  const write = state.write;
  state.write = async function(path, text, expected) {
    await write.call(this, path, text, expected);
    if (!this.spaces.some(item => item.id === 'new')) this.spaces.push({ id: 'new', name: 'P: parent', machine: null });
  };
  await assert.rejects(renameWorkstream(missing, 'P: renamed', ['/vault']), /no longer exists/);
  assert.equal(state.files.get('/vault/parent.md'), original(missing.name));
  assert.ok(state.shared['workstreams.known'][JSON.stringify([null, 'P: parent'])]);
  assert.deepEqual(state.commands, []);
});


test("renaming a remembered tree moves the records including spaceless descendants", async () => {
  const state = fixture();
  state.files.clear();
  const parent = { id: 'p', name: 'P', machine: null }, child = { id: 'c', name: 'P: a: b', machine: null };
  state.spaces = [parent, child];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  await renameWorkstream({ name: 'P: a', machine: null, group: 'P', withoutSpace: true }, 'P: x', ['/vault']);
  assert.deepEqual(Object.values(state.shared['workstreams.known']).map(item => item.name).sort(), ['P', 'P: x', 'P: x: b']);
  assert.deepEqual(state.commands.map(({ name, args }) => ({ name, args })), [{ name: 'space.rename', args: { id: 'c', name: 'P: x: b' } }]);
});

test("cascade rename refuses offline remembered spaces before changing notes or records", async () => {
  for (const layout of ['unavailable', 'loading', 'ready']) {
    const state = fixture();
    const parent = { id: 'a', name: 'P: a', machine: null };
    const child = { id: 'ws/b', name: 'P: a: b', machine: 'ws' };
    state.spaces = [parent, child];
    state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
    state.files = new Map([['/vault/a.md', original(parent.name)], ['/vault/b.md', original(child.name)]]);
    rememberWorkstreams(groupSpaces(state.spaces, []));
    state.spaces = [parent];
    state.machines[1].layout = layout;
    const saved = state.shared['workstreams.known'];
    await assert.rejects(renameWorkstream(parent, 'P: renamed', ['/vault']), /ws is offline; rename it once it's back/);
    assert.equal(state.shared['workstreams.known'], saved);
    assert.equal(state.files.get('/vault/a.md'), original(parent.name));
    assert.equal(state.files.get('/vault/b.md'), original(child.name));
    assert.deepEqual(state.writes, []);
    assert.deepEqual(state.commands, []);
  }
});

test("cascade rename rolls notes back if a descendant goes offline during the transaction", async () => {
  const state = fixture();
  const parent = { id: 'a', name: 'P: a', machine: null };
  const child = { id: 'ws/b', name: 'P: a: b', machine: 'ws' };
  state.spaces = [parent, child];
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'ready' }];
  state.files = new Map([['/vault/a.md', original(parent.name)]]);
  rememberWorkstreams(groupSpaces(state.spaces, []));
  const saved = state.shared['workstreams.known'], write = state.write;
  state.write = async function(path, text, expected) {
    await write.call(this, path, text, expected);
    this.machines[1].layout = 'unavailable';
    this.spaces = [parent];
  };
  await assert.rejects(renameWorkstream(parent, 'P: renamed', ['/vault']), /ws is offline; rename it once it's back/);
  assert.equal(state.shared['workstreams.known'], saved);
  assert.equal(state.files.get('/vault/a.md'), original(parent.name));
  assert.deepEqual(state.commands, []);
});

test("offline spaceless descendants do not block a cascade rename", async () => {
  const state = fixture();
  const parent = { id: 'a', name: 'P: a', machine: null };
  state.spaces = [{ id: 'p', name: 'P', machine: null }, parent];
  state.machines = [{ name: null, layout: 'ready' }, { name: 'ws', layout: 'unavailable' }];
  state.files.clear();
  rememberWorkstreams(groupSpaces(state.spaces, []));
  state.shared['workstreams.known'][JSON.stringify(['ws', 'P: a: empty'])] = { name: 'P: a: empty', machine: 'ws', project: 'P' };
  await renameWorkstream(parent, 'P: renamed', []);
  assert.ok(state.shared['workstreams.known'][JSON.stringify(['ws', 'P: renamed: empty'])]);
  assert.deepEqual(state.commands.map(command => command.args), [{ id: 'a', name: 'P: renamed' }]);
});

test("a rename cannot overwrite another remembered workstream", async () => {
  const state = fixture();
  state.files.clear();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: a', machine: null }, { id: 'b', name: 'P: b', machine: null }];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  const saved = state.shared['workstreams.known'];
  await assert.rejects(renameWorkstream(state.spaces[1], 'P: b', ['/vault']), /already exists/);
  assert.equal(state.shared['workstreams.known'], saved);
  assert.deepEqual(state.commands, []);
});

test("moving a remembered subtree updates each record's project", async () => {
  const state = fixture();
  state.files.clear();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: a: child', machine: null }, { id: 'q', name: 'Q', machine: null }];
  rememberWorkstreams(groupSpaces(state.spaces, [], { q: 'Q' }));
  await renameWorkstream({ name: 'P: a', machine: null, group: 'P', withoutSpace: true }, 'P: a', ['/vault'], () => true, [], 'Q');
  assert.equal(state.shared['workstreams.known'][JSON.stringify([null, 'P: a'])].project, 'Q');
  assert.equal(state.shared['workstreams.known'][JSON.stringify([null, 'P: a: child'])].project, 'Q');
});

test("moving provisional workstreams finalizes their selected project", async () => {
  const state = fixture();
  state.files.clear();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: a: child', machine: null }, { id: 'q', name: 'Q', machine: null }];
  rememberWorkstreams(groupSpaces(state.spaces, [], { q: 'Q' }), new Set(), false);
  await renameWorkstream({ name: 'P: a', machine: null, group: 'P', withoutSpace: true }, 'P: a', ['/vault'], () => true, [], 'Q');
  for (const name of ['P: a', 'P: a: child']) {
    const record = state.shared['workstreams.known'][JSON.stringify([null, name])];
    assert.equal(record.project, 'Q');
    assert.equal(record.tentative, undefined);
  }
});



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
  assert.ok(linked.some(item => item.action === 'open-space'));
  assert.ok(linked.some(item => item.action === 'unlink'));
  assert.ok(linked.some(item => item.action === 'link'));
  const unlinked = WorkstreamDialog.prototype.menuItems.call({ menu: "space", p: {} });
  assert.ok(unlinked.some(item => item.action === 'link'));
  assert.ok(!unlinked.some(item => item.action === 'unlink' || item.action === 'open-space'));
  const project = WorkstreamDialog.prototype.menuItems.call({ menu: "project", p: {}, project: { note: { file: "p" } } });
  assert.ok(project.some(item => item.action === 'open-project'));
});

test("new projects keep their emoji and moves suggest that emoji in the prefix", () => {
  const state = fixture();
  const dialog = { space, alive: () => true, confirm(view) { this.view = view; }, close() {} };
  WorkstreamDialog.prototype.moveTo.call(dialog, { name: "🧪 FAFO", note: null }, false, { notify() {} });
  assert.equal(state.shared["workstreams.projects"], undefined);
  assert.equal(dialog.pendingMove.suggestion, "🧪 FAFO: old");
  assert.equal(dialog.view, "move-confirm");
});

test("moving a nested space to its project offers to lift it and its children", async () => {
  const state = fixture();
  const parent = { id: 'p', name: 'Pooling', machine: null };
  const branch = { id: 'b', name: 'Pooling: fallback', machine: null };
  const nested = { id: 'n', name: 'Pooling: fallback: rms', machine: null };
  const child = { id: 'c', name: 'Pooling: fallback: rms: child', machine: null };
  state.spaces = [parent, branch, nested, child];
  state.files = new Map([['/vault/nested.md', original(nested.name)], ['/vault/child.md', original(child.name)]]);
  const project = { name: '🎱 Account Pooling', note: { file: '🎱 Account Pooling', type: 'project-index', prefix: 'Pooling', spaces: [], links: [] } };
  let pending;
  const dialog = { space: nested, p: { dirs: ['/vault'], notes: [project.note] }, alive: () => true,
    confirm(view) { this.view = view; }, perform(_cx, work) { pending = work(); } };
  WorkstreamDialog.prototype.moveTo.call(dialog, project, false, { notify() {} });
  assert.equal(dialog.view, 'move-confirm');
  assert.equal(dialog.pendingMove.suggestion, 'Pooling: rms');
  assert.deepEqual(state.commands, []);
  WorkstreamDialog.prototype.moveChoice.call(dialog, true, {});
  await pending;
  assert.deepEqual(state.commands.map(command => command.args.name), ['Pooling: rms', 'Pooling: rms: child']);
  assert.match(state.files.get('/vault/nested.md'), /Pooling: rms/);
  assert.match(state.files.get('/vault/child.md'), /Pooling: rms: child/);
});

test("keeping a nested space's name preserves its name and project assignment", () => {
  const state = fixture();
  const nested = { id: 'n', name: 'Pooling: fallback: rms', machine: null };
  state.spaces = [{ id: 'p', name: 'Pooling', machine: null }, nested];
  const project = { name: 'Pooling', note: null };
  const dialog = { space: nested, p: { notes: [] }, alive: () => true,
    confirm(view) { this.view = view; }, close() { this.closed = true; } };
  WorkstreamDialog.prototype.moveTo.call(dialog, project, false, { notify() {} });
  assert.equal(dialog.view, 'move-confirm');
  WorkstreamDialog.prototype.moveChoice.call(dialog, false, {});
  assert.deepEqual(state.commands, []);
  assert.deepEqual(state.shared['workstreams.projects'], { n: 'Pooling' });
  assert.equal(dialog.closed, true);
});

test("moving a top-level workstream or its main to the same project does not suggest a rename", () => {
  const project = { name: '🎱 Account Pooling', note: { file: '🎱 Account Pooling', type: 'project-index', prefix: 'Pooling', spaces: [], links: [] } };
  for (const name of ['Pooling: rms', 'Pooling', 'Account Pooling']) {
    const state = fixture();
    const target = { id: 's', name, machine: null };
    state.spaces = [target];
    const dialog = { space: target, p: { notes: [project.note] }, alive: () => true,
      confirm() { assert.fail('unexpected rename confirmation'); }, moveChoice: WorkstreamDialog.prototype.moveChoice, close() {} };
    WorkstreamDialog.prototype.moveTo.call(dialog, project, false, { notify() {} });
    assert.equal(dialog.pendingMove.suggestion, null);
    assert.deepEqual(state.commands, []);
    assert.equal(state.shared['workstreams.projects'].s, project.name);
  }
});

test("a move into a project suggests <prefix>: <last segment> whatever prefix or emoji the space had", () => {
  const project = { name: '🎱 Account Pooling', note: { file: '🎱 Account Pooling', type: 'project-index', prefix: 'Pooling', spaces: [], links: [] } };
  const suggest = (name, target = project) => {
    fixture();
    const dialog = { space: { id: 's', name, machine: null }, p: { notes: [] }, alive: () => true, confirm() {}, moveChoice() {}, close() {} };
    WorkstreamDialog.prototype.moveTo.call(dialog, target, false, { notify() {} });
    return dialog.pendingMove.suggestion;
  };
  assert.equal(suggest('🎱 Pooling: fallback: rms'), 'Pooling: rms');
  assert.equal(suggest('Account Pooling: fallback: rms'), 'Pooling: rms');
  assert.equal(suggest('Other: fallback: rms'), 'Pooling: rms');
  assert.equal(suggest('Pooling: fallback:  rms'), 'Pooling: rms');
  assert.equal(suggest('MAZE enforce'), 'Pooling: MAZE enforce');
  for (const name of ['🎱 Pooling: rms', '🎱 Pooling', '🎱 Account Pooling']) assert.equal(suggest(name), null, name);
  const emoji = { name: 'Account Pooling', note: { file: 'Account Pooling', type: 'project-index', prefix: '🎱 Pooling', spaces: [], links: [] } };
  assert.equal(suggest('Pooling', emoji), null);
  assert.equal(suggest('Pooling: fallback: rms', emoji), '🎱 Pooling: rms');
  assert.equal(suggest('Pooling: rms', emoji), null);
  assert.equal(suggest('🧪: one', { name: '🔥', note: null }), '🔥: one');
  assert.equal(suggest('🔥: one', { name: '🔥', note: null }), null);
});

test("pickers find a project's main by its space name or note prefix", () => {
  const dialog = { input: { value: () => 'cavm' }, choices: [
    { label: '🎱 Cloud Account Vending (project)', space: { name: 'CAVM' } },
    { label: 'Cloud Account Vending', project: { note: { prefix: 'CAVM' } } },
    { label: 'Rituals', space: { name: 'Rituals' } }] };
  assert.deepEqual(WorkstreamDialog.prototype.filtered.call(dialog).map(choice => choice.label), ['🎱 Cloud Account Vending (project)', 'Cloud Account Vending']);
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
  assert.deepEqual(dialog.pendingLink, { path: "/vault/selected.md", suggestion: "Project: old", projectName: "Project" });
  assert.deepEqual(state.commands, []);
  WorkstreamDialog.prototype.linkChoice.call(dialog, false, {});
  await pending;
  assert.doesNotMatch(state.files.get("/vault/a.md"), /  - old/);
  assert.doesNotMatch(state.files.get("/vault/b.md"), /  - old/);
  assert.match(state.files.get("/vault/selected.md"), /"old"/);
  assert.deepEqual(state.shared["workstreams.promoted"], { Project: "s1" });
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
    p: { note: { file: "a", path: "/vault/a.md" }, dirs: ["/vault"], notes: [{ file: "Project", type: "project-index", spaces: [], links: [] }] },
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

test("renaming a parent updates descendant spaces, linked notes and the project prefix", async () => {
  const state = fixture();
  const parent = { id: 'p', name: 'Pool', machine: null };
  const child = { id: 'c', name: 'Pool: child', machine: null };
  const grandchild = { id: 'g', name: 'Pool: child: leaf', machine: null };
  state.spaces = [parent, child, grandchild];
  state.files = new Map([
    ['/vault/project.md', '---\ntype: project-index\nherdr_prefix: Pool\nherdr_spaces: [Pool]\n---\n'],
    ['/vault/child.md', original('Pool: child')],
    ['/vault/leaf.md', original('Pool: child: leaf')],
  ]);
  const note = { path: '/vault/project.md', type: 'project-index', file: 'Project', prefix: 'Pool', spaces: ['Pool'], links: [] };
  await renameWorkstream(parent, 'New Pool', ['/vault'], undefined, [note]);
  assert.deepEqual(state.commands.map(command => command.args.name), ['New Pool', 'New Pool: child', 'New Pool: child: leaf']);
  assert.match(state.files.get('/vault/project.md'), /herdr_prefix: "New Pool"/);
  assert.match(state.files.get('/vault/child.md'), /New Pool: child/);
  assert.match(state.files.get('/vault/leaf.md'), /New Pool: child: leaf/);
});

test("reparenting moves descendants and their associations to the target project", async () => {
  const state = fixture();
  const parent = { id: 'p', name: 'P', machine: null };
  const child = { id: 'c', name: 'P: a', machine: null };
  const leaf = { id: 'l', name: 'P: a: leaf', machine: null };
  state.spaces = [parent, child, leaf];
  state.files = new Map([['/vault/child.md', original('P: a')], ['/vault/leaf.md', original('P: a: leaf')]]);
  await renameWorkstream(child, 'Q: a', ['/vault'], undefined, [], 'Q');
  assert.deepEqual(state.commands.map(command => command.args.name), ['Q: a', 'Q: a: leaf']);
  assert.deepEqual(state.shared['workstreams.projects'], { c: 'Q', l: 'Q' });
  assert.match(state.files.get('/vault/leaf.md'), /Q: a: leaf/);
});

test("closing a parent closes its tabs while its children keep it visible", async () => {
  const state = fixture();
  const parent = { id: 'p', name: 'P: parent', machine: null };
  state.spaces = [{ id: 'root', name: 'P', machine: null }, parent, { id: 'c', name: 'P: parent: child', machine: null }];
  const dialog = { p: { notes: [], hasChildren: true }, space: parent, alive: () => true,
    close() { this.closed = true; }, open(view) { this.view = view; } };
  WorkstreamDialog.prototype.choose.call(dialog, 'close', { notify() {} });
  assert.equal(dialog.view, 'close-confirm');
  dialog.view = 'close-confirm';
  WorkstreamDialog.prototype.submit.call(dialog, {});
  assert.deepEqual(state.commands.map(({ name, args }) => ({ name, args })), [{ name: 'space.close', args: { id: 'p', confirmed: true } }]);
  state.spaces = state.spaces.filter(item => item.id !== 'p');
  const { groupSpaces, treeOrder } = await import('../mods/workstreams/registry.js');
  const entry = treeOrder(groupSpaces(state.spaces, [])[0], new Set()).find(item => item.item.name === 'P: parent');
  assert.equal(entry.item.space, null);
  assert.equal(entry.children[0].item.space.id, 'c');
});

test("new tab works on workstreams with and without spaces", () => {
  const state = fixture(), missing = { name: 'P: parent', machine: null, withoutSpace: true };
  const menu = WorkstreamDialog.prototype.menuItems.call({ menu: 'space', p: { space: missing } });
  assert.ok(menu.some(item => item.action === 'new-tab'));
  assert.ok(!menu.some(item => item.action === 'close'));
  WorkstreamDialog.prototype.choose.call({ space: missing, p: {}, close() {} }, 'new-tab', {});
  WorkstreamDialog.prototype.choose.call({ space, p: {}, close() {} }, 'new-tab', {});
  assert.deepEqual(state.commands.map(({ name, args }) => ({ name, args })), [
    { name: 'space.new', args: { name: 'P: parent', machine: '' } }, { name: 'tab.new', args: { space: 's1' } },
  ]);
});

test("renaming and moving a workstream without a space updates all descendants and its note", async () => {
  const state = fixture(), missing = { name: 'P: parent', machine: null, withoutSpace: true };
  state.spaces = [{ id: 'c', name: 'P: parent: nested: child', machine: null }, { id: 'd', name: 'P: parent: other', machine: null }];
  state.files = new Map([['/vault/parent.md', original(missing.name)], ['/vault/nested.md', original('P: parent: nested')], ['/vault/child.md', original(state.spaces[0].name)]]);
  await renameWorkstream(missing, 'Q: parent', ['/vault'], undefined, [], 'Q');
  assert.deepEqual(state.commands.map(command => command.args.name), ['Q: parent: nested: child', 'Q: parent: other']);
  assert.deepEqual(state.shared['workstreams.projects'], { c: 'Q', d: 'Q' });
  assert.match(state.files.get('/vault/parent.md'), /Q: parent/);
  assert.match(state.files.get('/vault/nested.md'), /Q: parent: nested/);
  assert.match(state.files.get('/vault/child.md'), /Q: parent: nested: child/);
});

test("linking and unlinking a workstream without a space uses its full name", async () => {
  const state = fixture(), missing = { name: 'P: parent', machine: null, withoutSpace: true };
  state.spaces = [{ id: 'c', name: 'P: parent: child', machine: null }];
  state.files = new Map([['/vault/old.md', original(missing.name)], ['/vault/new.md', original('other')]]);
  await linkWorkstream(missing, '/vault/new.md', ['/vault']);
  assert.doesNotMatch(state.files.get('/vault/old.md'), /P: parent/);
  assert.match(state.files.get('/vault/new.md'), /P: parent/);
  await unlinkWorkstream(missing, ['/vault']);
  assert.doesNotMatch(state.files.get('/vault/new.md'), /P: parent/);
});

test("keeping a spaceless workstream's name moves every descendant", () => {
  const state = fixture(), missing = { name: 'P: parent', machine: null, withoutSpace: true };
  state.spaces = [{ id: 'c', name: 'P: parent: child', machine: null }, { id: 'd', name: 'P: parent: other', machine: null }];
  const dialog = { space: missing, p: { notes: [] }, alive: () => true, pendingMove: { project: { name: 'Q' } }, close() {} };
  WorkstreamDialog.prototype.moveChoice.call(dialog, false, {});
  assert.deepEqual(state.shared['workstreams.projects'], { c: 'Q', d: 'Q' });
});

test("a PR agent opens in its workstream even when it has no space", async () => {
  const state = fixture(), missing = { name: 'P: parent', machine: null, withoutSpace: true };
  state.spaces = [{ id: 'c', name: 'P: parent: child', machine: null }];
  state.exec = async () => ({ code: 0, stdout: 'worktree /repo\0branch refs/heads/main\0\0', stderr: '' });
  const pr = { number: 7, headRefName: 'branch', url: 'https://github.com/org/repo/pull/7' };
  await startPrAgent(pr, 'org/repo', missing, [{ repo: 'org/repo', root: '/repo', machine: null }], null);
  assert.equal(state.commands[0].name, 'space.new');
  assert.equal(state.commands[0].args.name, missing.name);
  assert.equal(state.commands[0].args.tab, 'pr-7');
});

test("inherited notes can be opened but not unlinked as the child's own note", () => {
  const menu = WorkstreamDialog.prototype.menuItems.call({ menu: 'space', p: { inheritedNote: { path: '/vault/parent.md' } } });
  assert.equal(menu[1].action, 'open-space');
  assert.ok(menu.some(item => item.action === 'link'));
  assert.ok(!menu.some(item => item.action === 'unlink'));
});

test("renaming a named main updates children using the project's distinct prefix", async () => {
  const state = fixture();
  const main = { id: 'p', name: 'Account Pooling', machine: null };
  const child = { id: 'c', name: 'Pool: fallback', machine: null };
  state.spaces = [main, child];
  state.files = new Map([['/vault/project.md', '---\ntype: project-index\nherdr_prefix: Pool\n---\n']]);
  const note = { path: '/vault/project.md', file: '🎱 Account Pooling', type: 'project-index', prefix: 'Pool', spaces: [], links: [] };
  await renameWorkstream(main, 'New Pool', ['/vault'], undefined, [note]);
  assert.deepEqual(state.commands.map(command => command.args.name), ['New Pool', 'New Pool: fallback']);
  assert.match(state.files.get('/vault/project.md'), /herdr_prefix: "New Pool"/);
});

test("renaming a prefix-only project retargets its explicit member overrides", async () => {
  const state = fixture();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'c', name: 'P: child', machine: null }];
  state.shared['workstreams.projects'] = { p: 'P', c: 'P' };
  await renameWorkstream(state.spaces[0], 'Q', ['/vault']);
  assert.deepEqual(state.shared['workstreams.projects'], { p: 'Q', c: 'Q' });
  assert.deepEqual(state.commands.map(command => command.args.name), ['Q', 'Q: child']);
});

test("a later subtree rename failure restores earlier names, notes and overrides", async () => {
  const state = fixture();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'c', name: 'P: child', machine: null }];
  state.files = new Map([['/vault/child.md', original('P: child')]]);
  state.shared['workstreams.projects'] = { p: 'P', c: 'P' };
  state.run = function(name, args) {
    if (args.id === 'c') throw new Error('machine unavailable');
    this.commands.push({ name, args });
  };
  await assert.rejects(renameWorkstream(state.spaces[0], 'Q', ['/vault']), /machine unavailable/);
  assert.deepEqual(state.commands.map(command => command.args.name), ['Q', 'P']);
  assert.deepEqual(state.shared['workstreams.projects'], { p: 'P', c: 'P' });
  assert.equal(state.files.get('/vault/child.md'), original('P: child'));
});

test("renaming an implicitly prefixed project preserves its note association", async () => {
  const state = fixture();
  state.spaces = [{ id: 'p', name: 'Pool', machine: null }, { id: 'c', name: 'Pool: child', machine: null }];
  state.files = new Map([['/vault/project.md', '---\ntype: project-index\n---\n']]);
  const note = { path: '/vault/project.md', file: '🎱 Pool', type: 'project-index', spaces: [], links: [] };
  await renameWorkstream(state.spaces[0], 'New Pool', ['/vault'], undefined, [note]);
  assert.match(state.files.get('/vault/project.md'), /herdr_prefix: "New Pool"/);
  assert.deepEqual(state.commands.map(command => command.args.name), ['New Pool', 'New Pool: child']);
});

test("a project rename stays guarded until every renamed space propagates", async () => {
  const state = fixture();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'c', name: 'P: child', machine: null }];
  state.files = new Map();
  let release, started;
  const waiting = new Promise(resolve => { release = resolve; });
  const startedScan = new Promise(resolve => { started = resolve; });
  state.exec = async () => { started(); await waiting; return { code: 1, stdout: '', stderr: '' }; };
  const operation = renameWorkstream(state.spaces[0], 'Q', ['/vault']);
  await startedScan;
  assert.ok(pendingRenames(state.spaces).p.running);
  await assert.rejects(renameWorkstream(state.spaces[1], 'P: other', ['/vault']), /already being renamed/);
  release();
  await operation;
  assert.ok(pendingRenames(state.spaces).p);
  state.spaces[0] = { ...state.spaces[0], name: 'Q' };
  assert.ok(pendingRenames(state.spaces).p);
  state.spaces[1] = { ...state.spaces[1], name: 'Q: child' };
  assert.deepEqual(pendingRenames(state.spaces), {});
});

test("a workstream menu runs look, act, edit, put away, delete, with a line between groups", () => {
  const menu = WorkstreamDialog.prototype.menuItems.call({ menu: 'space', p: { note: { path: '/a.md', file: 'a' }, doneTargets: ['t'], space: { id: 's' } }, project: null });
  assert.deepEqual(menu.map(item => `${item.divider ? '| ' : ''}${item.action}`), [
    'see-prs', 'open-space',
    '| mark-done', 'new-tab', 'new',
    '| rename', 'move', 'link', 'unlink',
    '| archive', 'close',
    '| delete',
  ]);
  const task = WorkstreamDialog.prototype.menuItems.call({ menu: 'space', p: { isTask: true, space: { withoutSpace: true } } });
  assert.equal(task.at(-1).action, 'archive', 'an empty group adds no line');
  assert.equal(task.filter(item => item.divider).length, 3);
});

test("a main space keeps both workstream and project menu actions", () => {
  const menu = WorkstreamDialog.prototype.menuItems.call({ menu: 'space', p: {}, project: { name: 'P', note: null } });
  assert.ok(menu.some(item => item.action === 'new'));
  assert.ok(menu.some(item => item.action === 'link-project'));
  assert.ok(menu.some(item => item.action === 'link'));
  assert.ok(menu.some(item => item.action === 'rename'));
});

test("any space's New workstream… nests under it; a main row uses its project prefix", () => {
  const prefill = (p, project) => {
    const dialog = { p, project, space: p.space, inputFor(value) { this.value = value; } };
    WorkstreamDialog.prototype.prompt.call(dialog, "new", { notify() {} });
    return dialog.value;
  };
  assert.equal(prefill({ parent: "MAZE enforce" }, null), "MAZE enforce: ");
  assert.equal(prefill({ parent: "Pooling: fallback" }, null), "Pooling: fallback: ");
  assert.equal(prefill({ parent: null }, { name: "🎱 CAVM Account Pooling", note: { type: "project-index", file: "🎱 CAVM Account Pooling", prefix: "Pooling" } }), "Pooling: ");
  assert.equal(prefill({}, null), "");
});

test("+ New offers a project, a workstream and a task, each opening its own dialog", () => {
  const state = fixture();
  const menu = WorkstreamDialog.prototype.menuItems.call({ menu: "add", p: {} });
  assert.deepEqual(menu.map(item => [item.label, item.action]), [["New project…", "new-project"], ["New workstream…", "new-workstream"], ["New task…", "new-task"]]);
  for (const { action } of menu) {
    WorkstreamDialog.prototype.choose.call({ p: {}, open: WorkstreamDialog.prototype.open, close() {} }, action, {});
    assert.equal(state.overlays.at(-1).props.menu, action);
  }
  assert.deepEqual(state.overlays.map(overlay => overlay.height), [180, 500, 180]);
});

test("New workstream… in a project or under a space prefills the right prefix", () => {
  fixture();
  const project = { name: "🎱 CAVM Account Pooling", note: { type: "project-index", file: "🎱 CAVM Account Pooling", prefix: "Pooling" } };
  const pick = choice => {
    const dialog = { p: { projects: [project], workstreams: [{ space: { id: "m", name: "MAZE enforce" }, group: "Tasks" }] }, inputFor(value) { this.value = value; },
      filtered() { return this.choices; }, alive: () => true, prompt: WorkstreamDialog.prototype.prompt };
    WorkstreamDialog.prototype.pick.call(dialog, "parent", { notify() {} });
    dialog.view = "picker"; dialog.at = dialog.choices.findIndex(choice);
    WorkstreamDialog.prototype.submit.call(dialog, { notify() {} });
    return dialog;
  };
  const inProject = pick(choice => choice.project);
  assert.deepEqual(inProject.choices.map(choice => [choice.label, choice.detail]), [["🎱 CAVM Account Pooling", "Project"], ["MAZE enforce", "Task"]]);
  assert.equal(inProject.promptKind, "new");
  assert.equal(inProject.value, "Pooling: ");
  assert.equal(pick(choice => choice.space).value, "MAZE enforce: ");
});

test("a new project is a local space that is its own project", () => {
  const state = fixture();
  state.run = function(name, args) { this.commands.push({ name, args }); if (name === "space.new") this.spaces = [...this.spaces, { id: "new", name: args.name, machine: null }]; };
  state.shared["workstreams.projects"] = { other: "Other" };
  createProject("FAFO", [], () => true);
  assert.deepEqual(state.commands, [{ name: "space.new", args: { name: "FAFO", folder: "/home", machine: "" } }]);
  assert.deepEqual(state.shared["workstreams.projects"], { other: "Other", new: "FAFO" });
  assert.deepEqual(state.shared["workstreams.pendingProjects"], {});
});

test("a new project's override lands when its space appears, even after the dialog closed", () => {
  const state = fixture();
  createProject("Late", [], () => true);
  assert.equal(state.shared["workstreams.projects"], undefined);
  assert.ok(state.shared["workstreams.pendingProjects"].Late);
  const remote = { id: "ws/late", name: "Late", machine: "ws" }, local = { id: "late", name: "Late", machine: null };
  reconcilePendingProjects([space, remote]);
  assert.equal(state.shared["workstreams.projects"], undefined);
  reconcilePendingProjects([space, remote, local]);
  assert.deepEqual(state.shared["workstreams.projects"], { late: "Late" });
  assert.deepEqual(state.shared["workstreams.pendingProjects"], {});
});

test("a pending project that never appears expires without an override", () => {
  const state = fixture();
  state.shared["workstreams.pendingProjects"] = { Gone: { previous: [], expires: 1 } };
  reconcilePendingProjects([space, { id: "g", name: "Gone", machine: null }], 2);
  assert.equal(state.shared["workstreams.projects"], undefined);
  assert.deepEqual(state.shared["workstreams.pendingProjects"], {});
});

test("a new project can't take a space's, project's or note prefix's name, emoji or not", () => {
  const state = fixture();
  state.spaces = [space, { id: "e", name: "🎱 Foo", machine: null }, { id: "a", name: "Bar: a", machine: null }, { id: "b", name: "Bar: b", machine: null }];
  state.shared["workstreams.projects"] = { x: "🧪 FAFO" };
  const notes = [{ type: "project-index", file: "🎱 CAVM Account Pooling", prefix: "Pooling", spaces: [] }, { type: "project-index", file: "📽️ Transfer", spaces: [] },
    { type: "task", file: "Ticket", project: "[[🧭 Roadmap]]", spaces: [] }];
  assert.throws(() => createProject("Foo", notes), /space named "Foo"/);
  for (const name of ["FAFO", "Pooling", "CAVM Account Pooling", "Transfer", "Bar", "Roadmap"]) assert.throws(() => createProject(name, notes), /already a project/, name);
});

test("a second New project… with the same name waits for the first", () => {
  const state = fixture();
  createProject("Late", [], () => true);
  assert.throws(() => createProject("🧪 Late", [], () => true), /already being created/);
  assert.equal(state.commands.length, 1);
  state.shared["workstreams.pendingProjects"].Late.expires = 0;
  createProject("Late", [], () => true);
  assert.equal(state.commands.length, 2);
});

test("a refused New project… leaves nothing behind", () => {
  const state = fixture();
  state.spaces = [space, { id: "e", name: "Foo", machine: null }];
  assert.throws(() => createProject("Foo", []), /space named/);
  assert.equal(state.commands.length, 0);
  assert.equal(state.shared["workstreams.pendingProjects"], undefined);
});

test("moving a main or renaming a non-main never changes a project note's prefix", async () => {
  const project = { path: '/vault/project.md', type: 'project-index', file: 'Project', prefix: 'Pool', spaces: [], links: [] };
  const originalNote = '---\ntype: project-index\nherdr_prefix: Pool\n---\n';
  for (const mode of ['reparent', 'link', 'non-main', 'promotion', 'colon', 'tab']) {
    const state = fixture();
    const parent = { id: 'p', name: 'Pool', machine: null }, child = { id: 'c', name: 'Pool: child', machine: null };
    state.spaces = [parent, child];
    state.files = new Map([['/vault/project.md', originalNote], ['/vault/link.md', '---\n---\n']]);
    if (mode === 'non-main') state.shared['workstreams.projects'] = { p: null };
    const source = mode === 'promotion' ? child : parent;
    await renameWorkstream(source, mode === 'colon' ? 'Q: Pool' : mode === 'tab' ? 'Q:\tPool' : 'Other', ['/vault'], undefined, [project], mode === 'reparent' ? 'Q' : null, mode !== 'promotion', mode === 'link' ? '/vault/link.md' : null);
    assert.equal(state.files.get('/vault/project.md'), originalNote, mode);
  }
});

test("move choice commits only after confirmation and preserves an explicit keep", async () => {
  const state = fixture();
  const project = { name: 'P', note: null };
  let closed = false;
  const dialog = { space, p: { notes: [], dirs: ['/vault'] }, alive: () => true,
    confirm(view) { this.view = view; }, close() { closed = true; }, moveChoice: WorkstreamDialog.prototype.moveChoice };
  WorkstreamDialog.prototype.moveTo.call(dialog, project, false, { notify() {} });
  assert.equal(state.shared['workstreams.projects'], undefined);
  assert.equal(state.shared['workstreams.promoted'], undefined);
  WorkstreamDialog.prototype.moveChoice.call(dialog, false, {});
  assert.equal(closed, true);
  assert.deepEqual(state.shared['workstreams.projects'], { s1: 'P' });
  assert.deepEqual(state.shared['workstreams.promoted'], { P: 's1' });
  assert.deepEqual(state.commands, []);
});

test("abandoned running rename guards do not survive a restart", () => {
  const state = fixture();
  state.shared['workstreams.renaming'] = { stale: { started: 1, running: true, expires: Date.now() + 300000, ids: ['s1'], changes: [{ id: 's1', name: 'new' }] } };
  assert.deepEqual(pendingRenames(state.spaces), {});
});

test("a failed cascade clears the running guard while rollback propagates", async () => {
  const state = fixture();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'c', name: 'P: child', machine: null }];
  state.files = new Map();
  state.run = function(name, args) {
    if (args.id === 'c') throw new Error('unavailable');
    this.commands.push({ name, args });
  };
  await assert.rejects(renameWorkstream(state.spaces[0], 'Q', ['/vault']), /unavailable/);
  assert.equal(state.shared['workstreams.renaming'].p.running, false);
  state.spaces[0] = { ...state.spaces[0], name: 'Q' };
  assert.ok(pendingRenames(state.spaces).p);
  state.spaces[0] = { ...state.spaces[0], name: 'P' };
  assert.deepEqual(pendingRenames(state.spaces), {});
});

test("confirmed rename moves the workstream without an early override", async () => {
  const state = fixture();
  let pending;
  const dialog = { space, p: { notes: [], dirs: ['/vault'] }, alive: () => true,
    confirm() {}, close() {}, perform(_cx, work) { pending = work(); }, moveChoice: WorkstreamDialog.prototype.moveChoice };
  WorkstreamDialog.prototype.moveTo.call(dialog, { name: 'P', note: null }, false, { notify() {} });
  assert.equal(state.shared['workstreams.projects'], undefined);
  WorkstreamDialog.prototype.moveChoice.call(dialog, true, {});
  await pending;
  assert.deepEqual(state.commands.map(command => command.args.name), ['P: old']);
  assert.deepEqual(state.shared['workstreams.projects'], { s1: 'P' });
  assert.deepEqual(state.shared['workstreams.promoted'], { P: 's1' });
});

test("closing a project main opens a centered confirmation and preserves its children as a project", async () => {
  const state = fixture(), parent = { id: 'p', name: 'P', machine: null };
  state.spaces = [parent, { id: 'c', name: 'P: child', machine: null }];
  const dialog = { p: { notes: [], space: parent }, space: parent, close() {}, open(menu) { WorkstreamDialog.prototype.open.call(this, menu); } };
  WorkstreamDialog.prototype.choose.call(dialog, 'close', {});
  const overlay = state.overlays.at(-1);
  assert.equal(overlay.kind, 'dialog');
  assert.equal(overlay.height, 180);
  assert.equal(overlay.props.menu, 'close-confirm');
  const confirm = new WorkstreamDialog({ ...overlay.props, overlay: 'overlay' }, { focus_handle: () => ({ focus() {} }) });
  confirm.submit({});
  assert.equal(state.shared['workstreams.promoted'].P, 'p');
  assert.deepEqual(state.commands.map(({ name, args }) => ({ name, args })), [{ name: 'space.close', args: { id: 'p', confirmed: true } }]);
  state.spaces = state.spaces.slice(1);
  const { groupSpaces } = await import('../mods/workstreams/registry.js');
  const groups = groupSpaces(state.spaces, [], {}, state.shared['workstreams.promoted']);
  assert.equal(groups[0].name, 'P');
  assert.equal(groups[0].tasks, false);
  assert.equal(state.spaces[0].name, 'P: child');
});

test("a spaceless rename rejects an unavailable machine and a real normalized name appearing during a note edit", async () => {
  const state = fixture(), missing = { name: 'P: parent', group: 'P', machine: null, withoutSpace: true };
  state.spaces = [{ id: 'c', name: 'P: parent: child', machine: null }];
  state.files = new Map([['/vault/parent.md', original(missing.name)]]);
  state.machines[0].layout = 'unavailable';
  await assert.rejects(renameWorkstream(missing, 'P: renamed', ['/vault']), /not ready/);
  state.machines[0].layout = 'ready';
  const write = state.write;
  state.write = async function(path, text, expected) {
    await write.call(this, path, text, expected);
    if (!this.spaces.some(item => item.id === 'new')) this.spaces.push({ id: 'new', name: '🧪 P: parent', machine: null });
  };
  await assert.rejects(renameWorkstream(missing, 'P: renamed', ['/vault']), /no longer exists/);
  assert.equal(state.files.get('/vault/parent.md'), original(missing.name));
  assert.deepEqual(state.commands, []);
});

test("same-named spaceless workstream actions target only their project", async () => {
  const state = fixture(), missing = { name: 'P: a', group: 'Q', machine: null, withoutSpace: true };
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'x', name: 'P: a: x', machine: null }, { id: 'q', name: 'Q', machine: null }, { id: 'y', name: 'P: a: y', machine: null }];
  state.shared['workstreams.projects'] = { y: 'Q' };
  await renameWorkstream(missing, 'Q: renamed', [], undefined, []);
  assert.deepEqual(state.commands.map(command => command.args), [{ id: 'y', name: 'Q: renamed: y' }]);
});

test("moving a vanished spaceless workstream never assigns an undefined space", () => {
  const state = fixture(), missing = { name: 'P: gone', group: 'P', machine: null, withoutSpace: true };
  const dialog = { space: missing, p: { notes: [] }, alive: () => true, pendingMove: { project: { name: 'Q' } }, close() {} };
  WorkstreamDialog.prototype.moveChoice.call(dialog, false, {});
  assert.deepEqual(state.shared['workstreams.projects'], {});
});

test("new tabs preserve a spaceless workstream's assigned project, while queued moves do not reserve its name", async () => {
  const state = fixture(), missing = { name: 'P: parent', group: 'Q', machine: null, withoutSpace: true };
  state.spaces = [{ id: 'c', name: 'P: parent: child', machine: null }];
  state.shared['workstreams.projects'] = { c: 'Q' };
  WorkstreamDialog.prototype.terminalMove.call({ p: { overlay: 'overlay', terminal: 't', notes: [] }, pendingDestination: { name: missing.name, workstream: missing }, alive: () => true, close() {} }, true, { notify() {}, spawn() {} });
  assert.equal(state.shared['workstreams.pendingProjects'], undefined);
  assert.equal(state.shared['workstreams.terminalMoves'][0].destination.workstream.group, 'Q');
  WorkstreamDialog.prototype.choose.call({ space: missing, p: {}, close() {} }, 'new-tab', {});
  state.spaces.push({ id: 'new', name: missing.name, machine: null });
  reconcilePendingProjects(state.spaces);
  assert.equal(state.shared['workstreams.projects'].new, 'Q');
  const { groupSpaces, treeOrder } = await import('../mods/workstreams/registry.js');
  const group = groupSpaces(state.spaces, [], state.shared['workstreams.projects']).find(item => item.name === 'Q');
  assert.equal(treeOrder(group, new Set()).find(entry => entry.item.space?.id === 'new').children[0].item.space.id, 'c');
});

test("a disappeared project's workstream cannot act on same-named descendants elsewhere", async () => {
  const state = fixture(), missing = { name: 'P: parent', group: 'Q', machine: null, withoutSpace: true };
  state.spaces = [{ id: 'c', name: 'P: parent: child', machine: null }];
  await assert.rejects(linkWorkstream(missing, '/vault/a.md', ['/vault']), /no longer exists/);
  assert.deepEqual(state.writes, []);
});

test("note operations validate a spaceless workstream in its note-defined project", async () => {
  const state = fixture(), missing = { name: 'P: parent', group: 'Project', machine: null, withoutSpace: true };
  state.spaces = [{ id: 'other', name: 'P: parent', machine: null }, { id: 'child', name: 'P: parent: child', machine: null }];
  state.shared['workstreams.projects'] = { other: 'Other' };
  state.files = new Map([['/vault/new.md', original('other')]]);
  const notes = [{ type: 'project-index', file: 'Project', prefix: 'P', spaces: [], links: [] }];
  await linkWorkstream(missing, '/vault/new.md', ['/vault'], undefined, notes);
  assert.match(state.files.get('/vault/new.md'), /P: parent/);
  await unlinkWorkstream(missing, ['/vault'], undefined, notes);
  assert.doesNotMatch(state.files.get('/vault/new.md'), /P: parent/);
});

test('a delayed terminal-menu action cannot mark a newer ask done', () => {
  const state = fixture();
  const agent = { address: 't', status: 'blocked', since: 1 }, terminal = { address: 't', labels: { 'workstreams.glance': '❓ Old?' } };
  state.agents = [agent];
  state.terminals = [terminal];
  const request = { address: 't', token: ackToken(agent, terminal) };
  agent.since++;
  terminal.labels['workstreams.glance'] = '❓ New?';
  markAgentsDone([request]);
  assert.equal(state.shared['workstreams.acks'], undefined);
  markAgentsDone([{ address: 't', token: ackToken(agent, terminal) }]);
  assert.equal(state.shared['workstreams.acks'].t.kind, 'done');
});

test('renaming an archived subtree moves its archive identities and deletion forgets them', async () => {
  const state = fixture();
  state.spaces = [
    { id: 'p', name: 'P', machine: null, tabs: [] },
    { id: 'a', name: 'P: old', machine: null, tabs: [] },
    { id: 'b', name: 'P: old: child', machine: null, tabs: [] },
  ];
  state.files.clear();
  rememberWorkstreams(groupSpaces(state.spaces, []));
  const old = JSON.stringify([null, 'P: old']), child = JSON.stringify([null, 'P: old: child']);
  state.shared['workstreams.archived'] = { [old]: true, [child]: true };
  await renameWorkstream(state.spaces[1], 'P: new', [], undefined, []);
  const renamed = JSON.stringify([null, 'P: new']), renamedChild = JSON.stringify([null, 'P: new: child']);
  assert.deepEqual(state.shared['workstreams.archived'], { [renamed]: true, [renamedChild]: true });
  state.spaces = [{ ...state.spaces[0] }, { ...state.spaces[1], name: 'P: new' }, { ...state.spaces[2], name: 'P: new: child' }];
  deleteWorkstream('P: new', null, []);
  assert.deepEqual(state.shared['workstreams.archived'], {});
});

test('renaming an archived loose task moves its archive key even without a remembered workstream', async () => {
  const state = fixture();
  state.files.clear();
  state.shared['workstreams.archived'] = { [JSON.stringify([null, 'old'])]: true };
  await renameWorkstream(space, 'new', [], undefined, []);
  assert.deepEqual(state.shared['workstreams.archived'], { [JSON.stringify([null, 'new'])]: true });
});

async function sendRequest(state, request) {
  const dir = '/requests', id = `r${state.requestNumber = (state.requestNumber ?? 0) + 1}`, at = Date.now();
  state.files.set(`${dir}/${id}.request.json`, JSON.stringify({ id, at, machine: null, ...request }));
  state.write = async (path, text, expected) => { assert.equal(state.files.get(path) ?? null, expected); state.files.set(path, text); };
  await processDeleteRequests(dir, [], at, []);
  return JSON.parse(state.files.get(`${dir}/${id}.result.json`));
}

test('CLI rename cascades through a folder and move carries its whole subtree', async () => {
  const state = fixture();
  state.files.clear();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: folder: child', machine: null }, { id: 'q', name: 'Q', machine: null }];
  state.shared['workstreams.projects'] = { q: 'Q' };
  rememberWorkstreams(groupSpaces(state.spaces, [], state.shared['workstreams.projects']));
  assert.equal((await sendRequest(state, { kind: 'rename', name: 'P: folder', newName: 'P: renamed' })).ok, true);
  assert.deepEqual(state.commands.map(({ name, args }) => ({ name, args })), [{ name: 'space.rename', args: { id: 'a', name: 'P: renamed: child' } }]);
  assert.ok(state.shared['workstreams.known'][JSON.stringify([null, 'P: renamed'])]);
  assert.ok(state.shared['workstreams.known'][JSON.stringify([null, 'P: renamed: child'])]);
  state.spaces[1] = { ...state.spaces[1], name: 'P: renamed: child' };
  assert.equal((await sendRequest(state, { kind: 'move', name: 'P: renamed', project: 'Q' })).ok, true);
  assert.equal(state.shared['workstreams.known'][JSON.stringify([null, 'P: renamed'])].project, 'Q');
  assert.equal(state.shared['workstreams.known'][JSON.stringify([null, 'P: renamed: child'])].project, 'Q');
  assert.equal(state.shared['workstreams.projects'].a, 'Q');
  assert.match((await sendRequest(state, { kind: 'move', name: 'P: renamed', project: 'Missing' })).error, /Unknown project/);
  assert.match((await sendRequest(state, { kind: 'rename', name: 'missing', newName: 'new' })).error, /Unknown workstream/);
});

test('CLI new, open and mark-done use real sidebar actions and reject unavailable targets', async () => {
  const state = fixture(); state.files.clear();
  state.spaces = [{ id: 'p', name: 'P', machine: null, tabs: [{ id: 't0' }] }, { id: 'a', name: 'P: root', machine: null, tabs: [{ id: 't1' }] }, { id: 'b', name: 'P: root: child', machine: null, tabs: [{ id: 't2' }] }];
  state.agents = [{ address: 'a1', space: 'a', status: 'blocked', since: 1 }, { address: 'a2', space: 'b', status: 'done', since: 1 }, { address: 'sub', space: 'b', status: 'blocked', since: 1 }];
  state.terminals = [{ address: 'a1' }, { address: 'a2' }, { address: 'sub', parent: 'a1' }];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  assert.equal((await sendRequest(state, { kind: 'mark-done', name: 'P: root' })).ok, true);
  assert.deepEqual(Object.keys(state.shared['workstreams.acks']).sort(), ['a1', 'a2']);
  assert.equal((await sendRequest(state, { kind: 'open', name: 'P: root' })).ok, true);
  assert.deepEqual(state.commands.slice(-2).map(({ name, args }) => ({ name, args })), [{ name: 'space.select', args: { id: 'a' } }, { name: 'tab.select', args: { id: 't1' } }]);
  assert.equal((await sendRequest(state, { kind: 'new', name: 'P: created by test', folder: '/repo', focus: true })).ok, true);
  assert.deepEqual(state.commands.at(-1).args, { name: 'P: created by test', folder: '/repo', machine: '', focus: true });
  assert.match((await sendRequest(state, { kind: 'new', name: 'P: root' })).error, /already exists/);
  for (const kind of ['open', 'mark-done']) assert.match((await sendRequest(state, { kind, name: 'missing' })).error, /Unknown workstream/);
  state.spaces[1].tabs = [];
  assert.match((await sendRequest(state, { kind: 'open', name: 'P: root' })).error, /no tabs/);
});

test('closed timestamps begin when a space disappears and survive subsequent renders', () => {
  const state = fixture();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: a', machine: null }];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  state.spaces.pop();
  rememberWorkstreams(groupSpaces(state.spaces, [], {}, {}, state.shared['workstreams.known']));
  const closedAt = state.shared['workstreams.known'][JSON.stringify([null, 'P: a'])].closedAt;
  assert.ok(Number.isFinite(closedAt));
  rememberWorkstreams(groupSpaces(state.spaces, [], {}, {}, state.shared['workstreams.known']));
  assert.equal(state.shared['workstreams.known'][JSON.stringify([null, 'P: a'])].closedAt, closedAt);
});

test('remote new uses Herdr default folder and reserves its name while the model catches up', async () => {
  const state = fixture(); state.files.clear();
  state.machines.push({ name: 'ws', layout: 'ready' });
  state.spaces = [{ id: 'a', name: 'P: remote creation test', machine: null }];
  assert.equal((await sendRequest(state, { kind: 'new', name: 'P: remote creation test', machine: 'ws', focus: false })).ok, true);
  assert.deepEqual(state.commands[0].args, { name: 'P: remote creation test', machine: 'ws', focus: false });
  assert.match((await sendRequest(state, { kind: 'new', name: 'P: remote creation test', machine: 'ws' })).error, /already exists/);
  state.machines[1].layout = 'unavailable';
  assert.match((await sendRequest(state, { kind: 'new', name: 'P: another', machine: 'ws' })).error, /not ready/);
});

test('CLI new honors unexpired project reservations on the same machine', async () => {
  const state = fixture(); state.files.clear(); state.spaces = [];
  state.machines.push({ name: 'ws', layout: 'ready' });
  createProject('Reserved project');
  assert.match((await sendRequest(state, { kind: 'new', name: 'Reserved project' })).error, /already exists/);
  assert.equal(state.commands.filter(command => command.name === 'space.new').length, 1);
  assert.equal((await sendRequest(state, { kind: 'new', name: 'Reserved project', machine: 'ws' })).ok, true);
  state.shared['workstreams.pendingProjects']['Expired project'] = { expires: Date.now() - 1, previous: [] };
  assert.equal((await sendRequest(state, { kind: 'new', name: 'Expired project' })).ok, true);
});

test('withdrawn rename requests do not change notes or spaces', async () => {
  const state = fixture(); state.files.clear();
  state.spaces = [{ id: 'p', name: 'P', machine: null }, { id: 'a', name: 'P: old', machine: null }];
  rememberWorkstreams(groupSpaces(state.spaces, []));
  let reads = 0;
  state.read = async path => path.endsWith('.request.json') && ++reads === 3 ? null : state.files.get(path) ?? null;
  const result = await sendRequest(state, { kind: 'rename', name: 'P: old', newName: 'P: new' });
  assert.match(result.error, /expired/);
  assert.deepEqual(state.commands, []);
  assert.ok(state.shared['workstreams.known'][JSON.stringify([null, 'P: old'])]);
});
