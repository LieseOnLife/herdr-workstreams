import test from "node:test";
import assert from "node:assert/strict";
import { jiraStatus, openspecCandidates, specProgress, ticketsFor } from "../mods/workstreams/tickets.js";
import { freshProblems, pullProblems } from "../mods/workstreams/pulls.js";
import { treeStatus } from "../mods/workstreams/registry.js";

test("Jira tickets come from the note's link and herdr_links, once each", () => {
  assert.deepEqual(ticketsFor({
    link: "https://datadoghq.atlassian.net/browse/CLOUDA-6188",
    links: ["https://github.com/a/b/pull/1", "https://datadoghq.atlassian.net/browse/clouda-6188?focusedCommentId=1", "https://datadoghq.atlassian.net/browse/CAVM-12"],
  }), [
    { key: "CLOUDA-6188", url: "https://datadoghq.atlassian.net/browse/CLOUDA-6188" },
    { key: "CAVM-12", url: "https://datadoghq.atlassian.net/browse/CAVM-12" },
  ]);
  assert.deepEqual(ticketsFor({ link: "https://example.com/browse/X-1", links: [] }), []);
  assert.deepEqual(ticketsFor(null), []);
});

test("an OpenSpec change resolves against the repo roots and counts its checkboxes", () => {
  assert.deepEqual(openspecCandidates("dd-source/openspec/changes/x/", ["/h/dd", "/h/repos/"], "/h"),
    ["/h/dd/dd-source/openspec/changes/x", "/h/repos/dd-source/openspec/changes/x"]);
  assert.deepEqual(openspecCandidates("~/dd/x/tasks.md", ["/r"], "/h"), ["/h/dd/x"]);
  assert.deepEqual(openspecCandidates("/abs/x", ["/r"], "/h"), ["/abs/x"]);
  assert.deepEqual(openspecCandidates(" ", ["/r"], "/h"), []);
  assert.deepEqual(specProgress("## 1\n- [x] one\n- [X] two\n  * [ ] three\n- not a task\n```\n- [ ] fenced\n```\n"), { done: 2, total: 3 });
});

test("the Jira status is read from acli's JSON, whatever its shape", () => {
  assert.equal(jiraStatus('{"key":"X-1","fields":{"status":{"name":"In Progress"}}}'), "In Progress");
  assert.equal(jiraStatus('{"status":"Done"}'), "Done");
  assert.equal(jiraStatus("not json"), null);
  assert.equal(jiraStatus('{"fields":{}}'), null);
});

test("PR problems name failed checks, and only what got worse is fresh", () => {
  const pr = { state: "OPEN", reviewDecision: "CHANGES_REQUESTED", statusCheckRollup: [
    { name: "lint", conclusion: "FAILURE" }, { context: "ci/build", state: "ERROR" }, { name: "lint", conclusion: "FAILURE" }, { name: "unit", conclusion: "SUCCESS" }] };
  const current = pullProblems(pr, 2);
  assert.deepEqual(current, { failing: ["ci/build", "lint"], threads: 2, changes: true });
  assert.equal(pullProblems({ ...pr, state: "MERGED" }, 2), null);
  assert.equal(pullProblems({ state: "OPEN", statusCheckRollup: [{ name: "unit", conclusion: "SUCCESS" }] }, 0), null);
  assert.deepEqual(freshProblems(null, current), ['checks "ci/build", "lint" failed', "2 review threads to answer", "changes requested"]);
  assert.deepEqual(freshProblems({ failing: ["lint"], threads: 1, changes: true }, current), ['check "ci/build" failed', "2 review threads to answer"]);
  assert.deepEqual(freshProblems(current, { failing: ["lint"], threads: 1, changes: true }), []);
});

test("urgent outranks needs you in a row's rollup", () => {
  const node = { item: { space: { id: "s" } }, children: [] };
  assert.equal(treeStatus(node, new Map([["s", [{ status: "blocked" }, { status: "urgent" }, { status: "working" }]]])), "urgent");
});
