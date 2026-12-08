import test from "node:test";
import assert from "node:assert/strict";
import { adjacentSpace, blockMoves, editPrefix, editSpaces, foldChange, foldKeys, groupSpaces, mainItem, parseNote, promotions, registryEventMatches, reparentName, sortGroups, spaceTree, stripTitleTag, subtreeRenames, suggestedSpaceName, treeOrder, treeStatus, workstreamKey, workstreamName } from "../mods/workstreams/registry.js";

test("block moves leave the block contiguous before or after the target, everything else in order", () => {
  const apply = (order, moves) => moves.reduce((list, { id, index }) => { const next = list.filter(item => item !== id); next.splice(index - 1, 0, id); return next; }, order);
  const cases = [
    [['X', 'A', 'Y', 'B'], ['X', 'Y'], ['B'], 'after', ['A', 'B', 'X', 'Y']],
    [['A', 'B', 'X', 'C', 'Y'], ['X', 'Y'], ['A'], 'before', ['X', 'Y', 'A', 'B', 'C']],
    [['A', 'X', 'B', 'C', 'Y'], ['X', 'Y'], ['B', 'C'], 'after', ['A', 'B', 'C', 'X', 'Y']],
    [['A', 'B', 'C', 'X'], ['X'], ['B', 'C'], 'before', ['A', 'X', 'B', 'C']],
  ];
  for (const [order, block, target, place, expected] of cases) assert.deepEqual(apply(order, blockMoves(order, block, target, place)), expected, `${block} ${place} ${target}`);
  assert.deepEqual(blockMoves(['X', 'A'], ['X'], ['A'], 'before'), []);
  assert.deepEqual(blockMoves(['X', 'A'], ['X'], ['gone'], 'after'), []);
});

test("a top-level drop lands where the sidebar shows it even when projects' spaces are interleaved", () => {
  const apply = (order, moves) => moves.reduce((list, { id, index }) => { const next = list.filter(item => item !== id); next.splice(index - 1, 0, id); return next; }, order);
  const sidebar = ids => {
    const spaces = ids.map(id => ({ id, name: id }));
    const rows = groupSpaces(spaces, []).flatMap(group => group.tasks ? group.items.map(item => ({ ...group, items: [item] })) : [group]);
    return sortGroups(rows, spaces).map(group => group.tasks ? group.items[0].space.name : group.name);
  };
  const p = ['P', 'P: child'], pooling = ['Pooling: a', 'Pooling: b'];
  for (const [order, block, target, place, expected] of [
    [['P', 'T', 'P: child', 'U'], ['U'], p, 'after', ['P', 'U', 'T']],
    [['P', 'T', 'U', 'P: child'], ['T'], p, 'after', ['P', 'T', 'U']],
    [['P: child', 'T', 'P', 'U'], ['U'], p, 'before', ['T', 'U', 'P']],
    [['Pooling: a', 'T', 'Pooling: b', 'U'], ['U'], pooling, 'after', ['Pooling', 'U', 'T']],
    [['T', 'Pooling: a', 'U', 'Pooling: b'], pooling, ['T'], 'before', ['Pooling', 'T', 'U']],
  ]) {
    const moves = blockMoves(order, block, target, place, target[0]);
    assert.deepEqual(sidebar(apply(order, moves)), expected, `${block} ${place} ${target[0]} in ${order}`);
  }
  assert.deepEqual(blockMoves(['P', 'T', 'U', 'P: child'], ['T'], p, 'after', 'P'), []);
});

test("drops an agent title's all-caps tag but keeps its glyphs and words", () => {
  assert.equal(stripTitleTag("π ⢰ 🐄 HERDR: Complete agent updates"), "π ⢰ 🐄 Complete agent updates");
  assert.equal(stripTitleTag("π > 🆚 CAVM: Check CAVM ownership"), "π > 🆚 Check CAVM ownership");
  assert.equal(stripTitleTag("XFER-2: Review transfer"), "Review transfer");
  for (const kept of ["Pooling: fallback", "A: one letter", "π 🐄 Fix PR #12: tests", "HERDR: ", "fb-pr7b", "~/dd/dd-source"]) assert.equal(stripTitleTag(kept), kept);
});

test("adds a space without changing other frontmatter or the body", () => {
  const original = '---\ntype: project-index\n# keep\nherdr_spaces:\n  - Existing\nother: value\n---\nBody\n';
  assert.equal(editSpaces(original, { add: "Pooling: fallback" }), '---\ntype: project-index\n# keep\nherdr_spaces:\n  - Existing\n  - "Pooling: fallback"\nother: value\n---\nBody\n');
});

test("removes and renames list entries while preserving comments", () => {
  const original = '---\nherdr_spaces: # spaces\n  - old # explanation\n  - keep\n# outside\ntype: project-index\n---\nBody\n';
  const renamed = editSpaces(original, { from: "old", to: "new: name" });
  assert.equal(renamed, '---\nherdr_spaces: # spaces\n  - "new: name" # explanation\n  - keep\n# outside\ntype: project-index\n---\nBody\n');
  assert.equal(editSpaces(renamed, { remove: "new: name" }), '---\nherdr_spaces: # spaces\n  # explanation\n  - keep\n# outside\ntype: project-index\n---\nBody\n');
});

test("creates frontmatter only when adding", () => {
  assert.equal(editSpaces('Body\n', { add: 'A: work' }), '---\nherdr_spaces:\n  - "A: work"\n---\nBody\n');
  assert.equal(editSpaces('Body\n', { remove: 'none' }), 'Body\n');
});

test("retains CRLF and unrelated bytes", () => {
  const original = '---\r\ntype: project-index\r\nherdr_spaces:\r\n  - old\r\n---\r\nBody\r\n';
  assert.equal(editSpaces(original, { from: 'old', to: 'new' }), '---\r\ntype: project-index\r\nherdr_spaces:\r\n  - "new"\r\n---\r\nBody\r\n');
  assert.equal(editPrefix(original, 'A: B'), '---\r\ntype: project-index\r\nherdr_spaces:\r\n  - old\r\nherdr_prefix: "A: B"\r\n---\r\nBody\r\n');
});

test("converts inline lists, preserving their trailing comment", () => {
  const original = '---\nherdr_spaces: [a, "b: c"] # keep\ntype: project-index\n---\n';
  const changed = editSpaces(original, { add: "d" });
  assert.equal(changed, '---\nherdr_spaces: # keep\n  - "a"\n  - "b: c"\n  - "d"\ntype: project-index\n---\n');
  assert.deepEqual(parseNote('note.md', changed).spaces, ['a', 'b: c', 'd']);
});

test("rejects incomplete frontmatter and preserves prefix comments", () => {
  assert.throws(() => editSpaces('---\ntitle: test\n', { add: 'x' }), /Incomplete frontmatter/);
  assert.equal(editPrefix('---\nherdr_prefix: old # keep\n---\nbody', 'new'), '---\nherdr_prefix: "new" # keep\n---\nbody');
});

test("parses and edits zero-indented block lists without moving following fields", () => {
  const original = '---\nherdr_spaces:\n- old # keep\n- other\ntype: project-index\n---\nbody\n';
  assert.deepEqual(parseNote('n.md', original).spaces, ['old', 'other']);
  const changed = editSpaces(original, { from: 'old', to: 'new' });
  assert.equal(changed, '---\nherdr_spaces:\n- "new" # keep\n- other\ntype: project-index\n---\nbody\n');
  assert.equal(editSpaces(changed, { add: 'third' }), '---\nherdr_spaces:\n- "new" # keep\n- other\n- "third"\ntype: project-index\n---\nbody\n');
});

test("rejects block scalars, continuations and incomplete inline lists", () => {
  assert.throws(() => editPrefix('---\nherdr_prefix: |\n  old\n---\n', 'new'), /Cannot edit multiline herdr_prefix/);
  assert.throws(() => editPrefix('---\nherdr_prefix: old\n  continuation\n---\n', 'new'), /Cannot edit multiline herdr_prefix/);
  assert.throws(() => editSpaces('---\nherdr_spaces: [a,\n  b]\n---\n', { add: 'c' }), /Cannot edit multiline inline herdr_spaces/);
  assert.throws(() => editSpaces('---\nherdr_spaces: ["a]b",\n  c]\n---\n', { add: 'd' }), /Cannot edit multiline inline herdr_spaces/);
  assert.throws(() => editSpaces('---\nherdr_spaces: >\n  old\n---\n', { add: 'new' }), /Cannot edit a block scalar/);
});

test("preserves comments after apostrophes in plain YAML scalars", () => {
  const original = "---\nherdr_spaces:\n  - Saje's work # explain\nherdr_prefix: Saje's group # comment\n---\n";
  assert.equal(editSpaces(original, { from: "Saje's work", to: 'next' }), '---\nherdr_spaces:\n  - "next" # explain\nherdr_prefix: Saje\'s group # comment\n---\n');
  assert.equal(editPrefix(original, 'next'), '---\nherdr_spaces:\n  - Saje\'s work # explain\nherdr_prefix: "next" # comment\n---\n');
});

test("groups arbitrary linked notes and strips emoji-free project prefixes", () => {
  const project = parseNote('/project.md', '---\ntype: project-index\n---\n', true);
  const linked = parseNote('/task.md', '---\nproject: "[[🎱 Project]]"\nherdr_spaces:\n  - "Project: work"\n---\n');
  project.file = '🎱 Project';
  const groups = groupSpaces([{ id: '1', name: 'Project: work' }, { id: '2', name: 'MAZE: one' }, { id: '3', name: 'misc' }], [project, linked]);
  assert.equal(groups.find(group => group.name === '🎱 Project').items[0].label, 'work');
  assert.deepEqual(groups.find(group => group.tasks).items.map(item => item.label), ['MAZE: one', 'misc']);
});

test("suggests a project prefix without silently renaming", () => {
  const project = { type: 'project-index', file: '🎱 Pooling Project', prefix: 'Pooling' };
  const task = { project: '[[🎱 Pooling Project|alias]]' };
  assert.equal(suggestedSpaceName('fallback', task, [project]), 'Pooling: fallback');
  assert.equal(suggestedSpaceName('Other: fallback', task, [project]), 'Pooling: fallback');
  assert.equal(suggestedSpaceName('Pooling: fallback', task, [project]), null);
  assert.equal(suggestedSpaceName('fallback', project, []), 'Pooling: fallback');
  assert.equal(suggestedSpaceName('fallback', { ...project, prefix: null }, []), '🎱 Pooling Project: fallback');
  assert.equal(suggestedSpaceName('fallback', task, []), null);
});

test("project grouping ignores leading emoji and prefers the note's emoji for display", () => {
  const spaces = [{ id: '1', name: 'FAFO: x' }, { id: '2', name: '🧪 FAFO: y' }];
  const [unnamed] = groupSpaces(spaces, []);
  assert.equal(unnamed.name, '🧪 FAFO');
  assert.deepEqual(unnamed.items.map(item => item.label), ['x', 'y']);
  const note = parseNote('/🎱 FAFO.md', '---\ntype: project-index\n---\n', true);
  const [named] = groupSpaces(spaces, [note]);
  assert.equal(named.name, '🎱 FAFO');
  assert.deepEqual(named.items.map(item => item.label), ['x', 'y']);
  assert.equal(named.projectNote.path, '/🎱 FAFO.md');
  const linked = parseNote('/task.md', '---\nproject: "[[FAFO]]"\nherdr_spaces: ["Different: z"]\n---\n');
  const [linkedGroup] = groupSpaces([{ id: '3', name: 'Different: z' }], [note, linked]);
  assert.equal(linkedGroup.name, '🎱 FAFO');
  assert.equal(suggestedSpaceName('other', linked, [note]), '🎱 FAFO: other');
});

test("emoji-only projects and prefixes remain distinct", () => {
  const notes = [parseNote('/🔥.md', '---\ntype: project-index\nherdr_prefix: "🔥"\n---\n', true),
    parseNote('/🧪.md', '---\ntype: project-index\nherdr_prefix: "🧪"\n---\n', true)];
  const groups = groupSpaces([{ id: '1', name: '🔥: one' }, { id: '2', name: '🧪: two' }], notes);
  assert.equal(groups.find(group => group.name === '🔥').items[0].label, 'one');
  assert.equal(groups.find(group => group.name === '🧪').items[0].label, 'two');
  assert.equal(groups.length, 2);
});

test("explicit emoji prefixes are used exactly for suggestions and matched without emoji", () => {
  const note = parseNote('/🎱 Pooling.md', '---\ntype: project-index\nherdr_prefix: "🧪 Pool"\n---\n', true);
  assert.equal(suggestedSpaceName('old', note, []), '🧪 Pool: old');
  const [group] = groupSpaces([{ id: '1', name: 'Pool: a' }, { id: '2', name: '🧪 Pool: b' }], [note]);
  assert.equal(group.name, '🎱 Pooling');
  assert.deepEqual(group.items.map(item => item.label), ['a', 'b']);
});

test("explicit grouping overrides take precedence, including Tasks and own project", () => {
  const note = parseNote('/linked.md', '---\nproject: "[[Original]]"\nherdr_spaces: ["Old: first", "Old: second", "solo"]\n---\n');
  const spaces = [{ id: '1', name: 'Old: first' }, { id: '2', name: 'Old: second' }, { id: '3', name: 'solo' }];
  const groups = groupSpaces(spaces, [note], { '1': 'Moved', '2': null, '3': 'solo' });
  assert.equal(groups.find(group => group.name === 'Moved').items[0].moved, true);
  assert.equal(groups.find(group => group.tasks).items[0].space.id, '2');
  assert.equal(groups.find(group => group.name === 'solo').items[0].space.id, '3');
  assert.equal(groupSpaces(spaces, [note]).find(group => group.name === 'Original').items.length, 3);
});

test("refuses multiline herdr_spaces without corrupting unrelated YAML", () => {
  for (const value of ["herdr_spaces: foo\n  bar", 'herdr_spaces: "foo\n  bar"', "herdr_spaces:\n  - |\n    foo", "herdr_spaces:\n  - foo\n    bar", "herdr_spaces:\n- >-\n  foo"]) {
    const text = `---\n${value}\nother: keep\n---\n`;
    assert.throws(() => editSpaces(text, { add: "new" }), /Cannot edit multiline/);
  }
});

test("project filenames provide an implicit prefix but explicit prefixes win", () => {
  const project = parseNote('/🎱 Example.md', '---\ntype: project-index\n---\n', true);
  const other = parseNote('/Other.md', '---\ntype: project-index\nherdr_prefix: Example\n---\n', true);
  const spaces = [{ id: '1', name: 'Example: work' }];
  assert.equal(groupSpaces(spaces, [project])[0].name, '🎱 Example');
  assert.equal(groupSpaces(spaces, [project, other])[0].name, 'Other');
});

test("vault watcher ignores dot folders and unrelated files but honors overflow", () => {
  assert.equal(registryEventMatches('/vault/', '/vault'), true);
  assert.equal(registryEventMatches('/vault', '/vault/Projects/note.md'), true);
  assert.equal(registryEventMatches('/vault', '/vault/.obsidian/workspace.json'), false);
  assert.equal(registryEventMatches('/vault', '/vault/.trash/note.md'), false);
  assert.equal(registryEventMatches('/vault', '/vault/Notes/.hidden/note.md'), false);
  assert.equal(registryEventMatches('/vault', '/vault/image.png'), false);
  assert.equal(registryEventMatches('/vault', '/vault-other/note.md'), false);
});

test("steps through spaces in sidebar order, wrapping and skipping collapsed groups", () => {
  const order = [{ id: 'a' }, { id: 'b', hidden: true }, { id: 'c' }, { id: 'd' }];
  assert.equal(adjacentSpace(order, 'a', 1), 'c');
  assert.equal(adjacentSpace(order, 'c', -1), 'a');
  assert.equal(adjacentSpace(order, 'd', 1), 'a');
  assert.equal(adjacentSpace(order, 'a', -1), 'd');
  // From a space inside a collapsed group, its neighbours in sidebar order.
  assert.equal(adjacentSpace(order, 'b', 1), 'c');
  assert.equal(adjacentSpace(order, 'b', -1), 'a');
  // Current space not in the sidebar yet: start at the top or the bottom.
  assert.equal(adjacentSpace(order, 'x', 1), 'a');
  assert.equal(adjacentSpace(order, undefined, -1), 'd');
});

test("stays put when no other space is visible", () => {
  assert.equal(adjacentSpace([], 'a', 1), null);
  assert.equal(adjacentSpace([{ id: 'a' }], 'a', 1), null);
  assert.equal(adjacentSpace([{ id: 'a' }, { id: 'b', hidden: true }], 'a', -1), null);
});

test("recognizes a main space by inferred prefix, note prefix, or emoji project name", () => {
  const prefix = groupSpaces([{ id: 'a', name: 'FAFO: work' }, { id: 'b', name: 'FAFO' }], [])[0];
  assert.equal(mainItem(prefix).space.id, 'b');
  const note = parseNote('/🎱 Account Pooling.md', '---\ntype: project-index\nherdr_prefix: Pooling\n---\n', true);
  const byPrefix = groupSpaces([{ id: '1', name: 'Pooling: work' }, { id: '2', name: 'Pooling' }], [note])[0];
  assert.equal(byPrefix.name, '🎱 Account Pooling');
  assert.equal(mainItem(byPrefix).space.id, '2');
  const byName = groupSpaces([{ id: '1', name: 'Pooling: work' }, { id: '3', name: 'Account Pooling' }], [note])[0];
  assert.equal(mainItem(byName).space.id, '3');
  assert.deepEqual(promotions([prefix, byPrefix, byName]), []);
});

test("lone inferred prefix stays a task with its whole name", () => {
  const spaces = [{ id: 'a', name: '#1907 CLOUDA-5004: Turn on the CAVM pool role' }, { id: 'b', name: 'A task' }];
  const groups = groupSpaces(spaces, []);
  assert.deepEqual(groups.flatMap(group => group.items.map(item => item.label)), spaces.map(space => space.name));
  assert.ok(groups.every(group => group.tasks));
  assert.deepEqual(promotions(groups), []);
});

test("promotion chooses the first member and the specified prefix", () => {
  const note = parseNote('/🎱 Pooling.md', '---\ntype: project-index\nherdr_prefix: Pool\n---\n', true);
  const first = { id: '1', name: 'Pool: first' }, second = { id: '2', name: 'Pool: second' };
  assert.deepEqual(promotions(groupSpaces([first, second], [note])), [{ space: first, name: 'Pool' }]);
  assert.deepEqual(promotions(groupSpaces([{ id: '1', name: 'P: first' }, { id: '2', name: 'P: second' }], [])), [{ space: { id: '1', name: 'P: first' }, name: 'P' }]);
  assert.deepEqual(promotions([{ name: 'Empty', tasks: false, projectNote: null, items: [] }]), []);
  const linked = parseNote('/task.md', '---\nproject: "[[🎱 Pooling]]"\nherdr_spaces: [freeform]\n---\n');
  const noPrefix = parseNote('/🎱 Pooling.md', '---\ntype: project-index\n---\n', true);
  assert.deepEqual(promotions(groupSpaces([{ id: '3', name: 'freeform' }], [noPrefix, linked])), [{ space: { id: '3', name: 'freeform' }, name: 'Pooling' }]);
});

test("tree derives missing ancestors and navigates visible spaces", () => {
  const names = ['P: a: b', 'P: orphan: x', 'P: a', 'P', 'P: a: b: c', 'P: z'];
  const spaces = names.map((name, i) => ({ id: String(i), name }));
  const group = groupSpaces(spaces, [])[0];
  const entries = treeOrder(group, new Set());
  assert.deepEqual(entries.map(entry => [entry.item.label, entry.depth]), [['P', 0], ['orphan', 1], ['x', 2], ['a', 1], ['b', 2], ['c', 3], ['z', 1]]);
  const folded = treeOrder(group, new Set(['space:2']));
  assert.deepEqual(folded.filter(entry => !entry.hidden && entry.item.space).map(entry => entry.item.space.id), ['3', '1', '2', '5']);
  const order = folded.filter(entry => entry.item.space).map(entry => ({ id: entry.item.space.id, hidden: entry.hidden }));
  assert.equal(adjacentSpace(order, '2', 1), '5');
  assert.equal(adjacentSpace(order, '4', -1), '2');
  assert.deepEqual(treeOrder(group, new Set(['P'])).filter(entry => !entry.hidden).map(entry => entry.item.space.id), ['3']);
});

test("missing workstreams share ancestors, follow their first descendant, and disappear", () => {
  const all = [{ id: 'p', name: 'P' }, { id: 'z', name: 'P: z' }, { id: 'c', name: 'P: a: b: c' }, { id: 'd', name: 'P: a: d' }];
  const entries = treeOrder(groupSpaces(all, [])[0], new Set());
  assert.deepEqual(entries.map(entry => workstreamName(entry.item)), ['P', 'P: z', 'P: a', 'P: a: b', 'P: a: b: c', 'P: a: d']);
  assert.equal(entries[2].item.space, null);
  assert.equal(entries[3].item.space, null);
  assert.equal(entries[5].parent.item, entries[2].item);
  assert.notEqual(workstreamKey(entries[2].item), 'space:P: a');
  assert.deepEqual([...foldKeys([workstreamKey(entries[2].item)])], [workstreamKey(entries[2].item)]);
  const withReal = treeOrder(groupSpaces([...all, { id: 'a', name: 'P: a' }], [])[0], new Set());
  assert.equal(withReal.filter(entry => workstreamName(entry.item) === 'P: a').length, 1);
  assert.equal(withReal.find(entry => workstreamName(entry.item) === 'P: a').item.space.id, 'a');
  const after = treeOrder(groupSpaces(all.slice(0, 2), [])[0], new Set());
  assert.ok(!after.some(entry => workstreamName(entry.item) === 'P: a'));
  const only = treeOrder(groupSpaces([{ id: 'c', name: 'P: a: b: c' }], [])[0], new Set());
  assert.deepEqual(only.map(entry => workstreamName(entry.item)), ['P: a', 'P: a: b', 'P: a: b: c']);
});

test("cross-machine ancestors prefer live spaces, then the laptop, without hiding real duplicates", () => {
  const known = {
    '[null,"P: parent"]': { name: 'P: parent', machine: null, project: 'P', spaceId: 'old' },
    '["ws","P: parent"]': { name: 'P: parent', machine: 'ws', project: 'P', spaceId: 'ws/p' },
  };
  const remote = { id: 'ws/p', name: 'P: parent', machine: 'ws' }, child = { id: 'ws2/c', name: 'P: parent: child', machine: 'ws2' };
  let entries = treeOrder(groupSpaces([child, remote], [], {}, {}, known)[0], new Set());
  assert.equal(entries.find(entry => workstreamName(entry.item) === child.name).parent.item.space.id, 'ws/p');
  assert.equal(entries.filter(entry => workstreamName(entry.item) === remote.name).length, 2);
  const laptop = { id: 'local/p', name: 'P: parent', machine: null };
  entries = treeOrder(groupSpaces([remote, child, laptop], [], {}, {}, known)[0], new Set());
  assert.equal(entries.find(entry => workstreamName(entry.item) === child.name).parent.item.space.id, 'local/p');
  assert.equal(entries.filter(entry => workstreamName(entry.item) === remote.name).length, 2);
});

test("same-machine parents own their children before cross-machine fallback", () => {
  const spaces = [
    { id: 'p', name: 'P', machine: null },
    { id: 'a', name: 'P: a', machine: null },
    { id: 'ws/a', name: 'P: a', machine: 'ws' },
    { id: 'ws/b', name: 'P: a: b', machine: 'ws' },
    { id: 'other/b', name: 'P: a: other', machine: 'other' },
  ];
  const entries = treeOrder(groupSpaces(spaces, [])[0], new Set());
  assert.equal(entries.find(entry => entry.item.space?.id === 'ws/b').parent.item.space.id, 'ws/a');
  assert.equal(entries.find(entry => entry.item.space?.id === 'other/b').parent.item.space.id, 'a');
});

test("real remembered records outrank laptop phantoms for merging and parent fallback", () => {
  for (const evidence of [{ spaceId: 'ws/a' }, { hadSpace: true }]) {
    const phantom = { name: 'P: a', machine: null, project: 'P' };
    const real = { name: 'P: a', machine: 'ws', project: 'P', ...evidence };
    const known = { '[null,"P: a"]': phantom, '["ws","P: a"]': real };
    const root = { id: 'p', name: 'P', machine: null };
    const child = { id: 'other/c', name: 'P: a: child', machine: 'other' };
    const group = groupSpaces([root, child], [], {}, {}, known)[0];
    assert.deepEqual(group.known, [real]);
    assert.deepEqual(group.mergedKnownKeys, [{ key: '[null,"P: a"]', owner: '["ws","P: a"]' }]);
    let entries = treeOrder(group, new Set());
    assert.equal(entries.find(entry => entry.item.space?.id === 'other/c').parent.item.machine, 'ws');

    // Exercise tree preference independently of groupSpaces' phantom merging.
    const raw = { ...group, known: [phantom, real] };
    entries = treeOrder(raw, new Set());
    assert.equal(entries.find(entry => entry.item.space?.id === 'other/c').parent.item.machine, 'ws');
  }
});

test("remote Swarm nests under the one laptop AWS Org Transfer", () => {
  const main = 'Pooling: AWS Org Transfer', swarm = `${main}: 🐝Swarm`;
  const spaces = [
    { id: 'main', name: main, machine: null },
    { id: 'ws/pr1', name: `${swarm}: pr1`, machine: 'ws' },
    { id: 'ws/pr2', name: `${swarm}: pr2`, machine: 'ws' },
  ];
  const known = {
    [JSON.stringify([null, main])]: { name: main, machine: null, project: 'Pooling', spaceId: 'main' },
    [JSON.stringify(['ws', swarm])]: { name: swarm, machine: 'ws', project: 'Pooling' },
  };
  const entries = treeOrder(groupSpaces(spaces, [], {}, {}, known)[0], new Set());
  assert.equal(entries.filter(entry => workstreamName(entry.item) === main).length, 1);
  const row = entries.find(entry => workstreamName(entry.item) === swarm);
  assert.equal(row.item.machine, 'ws');
  assert.equal(row.parent.item.space.id, 'main');
  assert.deepEqual(row.children.map(child => child.item.space.id), ['ws/pr1', 'ws/pr2']);
});

test("spaceless workstreams roll up status, inherit notes, and rename descendants", () => {
  const note = parseNote('/a.md', '---\nherdr_spaces: ["P: a"]\n---\n');
  const spaces = [{ id: 'c', name: 'P: a: b: c' }, { id: 'd', name: 'P: a: d' }];
  const entries = treeOrder(groupSpaces(spaces, [note])[0], new Set());
  const parent = entries[0];
  assert.equal(parent.item.note, note);
  assert.equal(entries[1].inheritedNote, note);
  assert.equal(treeStatus(parent, new Map([['c', [{ status: 'working' }]], ['d', [{ status: 'urgent' }]]])), 'urgent');
  assert.deepEqual(subtreeRenames(parent, 'Q: x').map(change => change.name), ['Q: x: b: c', 'Q: x: d']);
});

test("same-named derived workstreams are scoped to their projects and do not share ambiguous notes", () => {
  const note = parseNote('/a.md', '---\nherdr_spaces: ["P: a"]\n---\n');
  const spaces = [{ id: 'p', name: 'P' }, { id: 'x', name: 'P: a: x' }, { id: 'q', name: 'Q' }, { id: 'y', name: 'P: a: y' }];
  const groups = groupSpaces(spaces, [note], { y: 'Q' });
  const p = treeOrder(groups.find(group => group.name === 'P'), new Set()).find(entry => entry.item.name === 'P: a');
  const q = treeOrder(groups.find(group => group.name === 'Q'), new Set()).find(entry => entry.item.name === 'P: a');
  assert.notEqual(workstreamKey(p.item), workstreamKey(q.item));
  assert.equal(p.item.label, 'a');
  assert.equal(q.item.label, 'P: a');
  assert.equal(p.item.note, null);
  assert.equal(q.item.note, null);
});

test("a spaceless workstream rolls up through real intermediate workstreams", () => {
  const spaces = [{ id: 'b', name: 'P: a: b' }, { id: 'c', name: 'P: a: b: c' }];
  const root = treeOrder(groupSpaces(spaces, [])[0], new Set())[0];
  assert.equal(treeStatus(root, new Map([['b', [{ status: 'working' }]], ['c', [{ status: 'urgent' }]]])), 'urgent');
});

test("the project prefix is not synthesized as a workstream", () => {
  const group = { name: 'Project', prefix: 'P: special', tasks: false, projectNote: null,
    items: [{ space: { id: 'c', name: 'P: special: a: child' }, label: 'special: a: child' }] };
  const entries = treeOrder(group, new Set());
  assert.deepEqual(entries.map(entry => [workstreamName(entry.item), entry.item.label]), [['P: special: a', 'a'], ['P: special: a: child', 'child']]);
});

test("leaf rows start folded, open once expanded, and only rows with children hide spaces", () => {
  const group = groupSpaces([{ id: 'p', name: 'P' }, { id: 'a', name: 'P: a' }, { id: 'b', name: 'P: b' }], [])[0];
  const rows = (folded, expanded) => treeOrder(group, new Set(folded), new Set(expanded)).map(entry => [entry.item.space.id, entry.closed, entry.hidden]);
  assert.deepEqual(rows([], []), [['p', false, false], ['a', true, false], ['b', true, false]]);
  assert.deepEqual(rows([], ['space:a']), [['p', false, false], ['a', false, false], ['b', true, false]]);
  assert.deepEqual(rows(['P'], ['space:a']), [['p', true, false], ['a', false, true], ['b', true, true]]);
  assert.deepEqual(rows(['space:a'], ['space:a'])[1], ['a', true, false]);
});

test("fold changes move a key between folded and opened", () => {
  assert.deepEqual(foldChange(new Set(['space:a']), new Set(), 'space:a', false), { collapsed: [], expanded: ['space:a'] });
  assert.deepEqual(foldChange(new Set(['P']), new Set(['space:a']), 'space:a', true), { collapsed: ['P', 'space:a'], expanded: [] });
  assert.deepEqual(foldChange(new Set(['space:a']), new Set(['space:a']), 'space:a', true, true), { collapsed: [], expanded: [] });
});

test("a re-folded leaf still shows a child added under it later", () => {
  const { collapsed, expanded } = foldChange(new Set(), new Set(['space:a']), 'space:a', true, true);
  const group = groupSpaces([{ id: 'p', name: 'P' }, { id: 'a', name: 'P: a' }, { id: 'b', name: 'P: a: b' }], [])[0];
  const rows = treeOrder(group, new Set(collapsed), new Set(expanded));
  assert.deepEqual(rows.map(entry => [entry.item.space.id, entry.hidden]), [['p', false], ['a', false], ['b', false]]);
});

test("fold keys normalize project labels and drop non-strings", () => {
  assert.deepEqual([...foldKeys(['🎱 Pooling', 'space:x', 7, '\u0000tasks'])], ['Pooling', 'space:x', '\u0000tasks']);
  assert.deepEqual([...foldKeys(undefined)], []);
});

test("folded status rolls up all descendants with blocked most urgent", () => {
  const group = groupSpaces([{ id: 'p', name: 'P', tabs: [{}] }, { id: 'a', name: 'P: a', tabs: [{}] }, { id: 'b', name: 'P: a: b', tabs: [{}] }], [])[0];
  const root = spaceTree(group)[0];
  const statuses = new Map([['p', [{ status: 'idle' }]], ['a', [{ status: 'done' }]], ['b', [{ status: 'blocked' }]]]);
  assert.equal(treeStatus(root, statuses), 'idle');
  assert.equal(treeStatus(root, statuses, true), 'blocked');
  statuses.delete('b');
  assert.equal(treeStatus(root, statuses, true), 'done');
});

test("a workstream with a space but no tabs rolls up its descendants", () => {
  const group = groupSpaces([{ id: 'p', name: 'P', tabs: [] }, { id: 'a', name: 'P: a', tabs: [{}] }], [])[0];
  const root = spaceTree(group)[0];
  assert.equal(treeStatus(root, new Map([['a', [{ status: 'checked' }, { status: 'done' }]]])), 'checked');
  assert.equal(treeStatus(root, new Map([['a', [{ status: 'checked' }, { status: 'blocked' }]]])), 'blocked');
});

test("children inherit the closest parent note without replacing their own", () => {
  const project = parseNote('/P.md', '---\ntype: project-index\n---\n', true);
  const child = parseNote('/child.md', '---\nherdr_spaces: ["P: a"]\n---\n');
  const group = groupSpaces([{ id: 'p', name: 'P' }, { id: 'a', name: 'P: a' }, { id: 'b', name: 'P: a: b' }], [project, child])[0];
  const entries = treeOrder(group, new Set());
  assert.equal(entries[0].inheritedNote, project);
  assert.equal(entries[1].item.note, child);
  assert.equal(entries[2].inheritedNote, child);
});

test("reparenting rejects self and the current parent", () => {
  const parent = { id: 'p', name: 'P' }, child = { id: 'a', name: 'P: a' }, descendant = { id: 'b', name: 'P: a: b' };
  assert.equal(reparentName(child, child, parent), null);
  assert.equal(reparentName(child, parent, parent), null);
  assert.equal(reparentName(child, { id: 'x', name: 'Other: x' }, parent), 'Other: x: a');
  const group = groupSpaces([parent, child, descendant], [])[0];
  const node = spaceTree(group)[0].children[0];
  assert.deepEqual(subtreeRenames(node, 'Other: a').map(change => change.name), ['Other: a', 'Other: a: b']);
});

test("reparenting distinguishes equal parent names in different projects", () => {
  const source = { id: 's', name: 'P: a: child' };
  const parent = { name: 'P: a', group: 'P', withoutSpace: true };
  const target = { name: 'P: a', group: 'Q', withoutSpace: true };
  assert.equal(reparentName(source, parent, parent), null);
  assert.equal(reparentName(source, target, parent, 'P', 'Q'), 'P: a: child');
});

test("a moved, differently prefixed member does not redefine its project's prefix", () => {
  const note = parseNote('/🎱 Project.md', '---\ntype: project-index\n---\n', true);
  const member = { id: 'a', name: 'Other: work' };
  const group = groupSpaces([member], [note], { a: 'Project' })[0];
  assert.equal(group.items[0].label, 'Other: work');
  assert.deepEqual(promotions([group]), [{ space: member, name: 'Project' }]);
});

test("non-prefixed children can themselves have named descendants", () => {
  const spaces = [{ id: 'p', name: 'P' }, { id: 'a', name: 'External' }, { id: 'b', name: 'External: child' }];
  const group = groupSpaces(spaces, [], { a: 'P', b: 'P' })[0];
  const entries = treeOrder(group, new Set());
  assert.deepEqual(entries.map(entry => [entry.item.label, entry.depth]), [['P', 0], ['External', 1], ['child', 2]]);
  assert.deepEqual(subtreeRenames(entries[1], 'Moved').map(change => change.name), ['Moved', 'Moved: child']);
});

test("rename cascades match either main or note prefix without an emoji", () => {
  const note = parseNote('/🎱 Account Pooling.md', '---\ntype: project-index\nherdr_prefix: Pool\n---\n', true);
  const spaces = [{ id: 'p', name: 'Account Pooling' }, { id: 'a', name: '🎱 Pool: child' },
    { id: 'b', name: 'Pool: child: leaf' }, { id: 'c', name: 'Account Pooling: direct' }];
  const root = spaceTree(groupSpaces(spaces, [note])[0])[0];
  assert.deepEqual(subtreeRenames(root, 'New Pool', 'Pool').map(change => change.name),
    ['New Pool', 'New Pool: child', 'New Pool: child: leaf', 'New Pool: direct']);
});

test("previously promoted projects remain headers when their main leaves", () => {
  const space = { id: 'a', name: 'P: remaining' };
  assert.equal(groupSpaces([space], [])[0].tasks, true);
  const group = groupSpaces([space], [], {}, { P: 'old-main' })[0];
  assert.equal(group.tasks, false);
  assert.equal(mainItem(group), null);
  assert.deepEqual(treeOrder(group, new Set()).map(entry => [entry.depth, entry.hidden]), [[1, false]]);
  assert.equal(treeOrder(group, new Set(['P']))[0].hidden, true);
});

test("nested names with whitespace separators follow parent renames", () => {
  const spaces = [{ id: 'p', name: 'P' }, { id: 'a', name: 'P:\tchild' }, { id: 'b', name: 'P:\tchild: leaf' }];
  const group = groupSpaces(spaces, [])[0], entries = treeOrder(group, new Set());
  assert.deepEqual(entries.map(entry => [entry.item.label, entry.depth]), [['P', 0], ['child', 1], ['leaf', 2]]);
  assert.deepEqual(subtreeRenames(entries[0], 'Q').map(change => change.name), ['Q', 'Q:\tchild', 'Q:\tchild: leaf']);
});
