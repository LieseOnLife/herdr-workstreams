import test from "node:test";
import assert from "node:assert/strict";
import { editPrefix, editSpaces, parseNote } from "../mods/workstreams/registry.js";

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
