import test from "node:test";
import assert from "node:assert/strict";
import { matchingAgents, newWorkstreamName, placedPulls, prunePullOverrides, repoLocation, worktreeFor } from "../mods/workstreams/pr-agent.js";
import { stackFor } from "../mods/workstreams/pulls.js";

const repo = "Org/repo";
const prs = [
  { number: 1, headRefName: "first", baseRefName: "main", state: "OPEN" },
  { number: 2, headRefName: "second", baseRefName: "first", state: "OPEN" },
  { number: 3, headRefName: "third", baseRefName: "second", state: "OPEN" },
];
const numbers = values => values.map(pr => pr.number);

test("a workstream override moves only one PR, not its stack", () => {
  const stack = stackFor(prs, ["first"], []);
  const overrides = { "org/repo#2": { space: "target" } };
  assert.deepEqual(numbers(placedPulls(stack, prs, repo, "source", "Project", overrides)), [1, 3]);
  assert.deepEqual(numbers(placedPulls([], prs, repo, "target", "Other", overrides)), [2]);
  assert.deepEqual(numbers(placedPulls(stack, prs, repo, "third-space", null, overrides)), [1, 3]);
  assert.deepEqual(numbers(placedPulls(stack, prs, repo, "source", "Project", {})), [1, 2, 3]);
});

test("a project override appears on its header instead of any workstream", () => {
  const overrides = { "org/repo#2": { project: "Other" } };
  assert.deepEqual(numbers(placedPulls(prs, prs, repo, "source", "Other", overrides)), [1, 3]);
  assert.deepEqual(numbers(placedPulls([], prs, repo, null, "Other", overrides)), [2]);
  assert.deepEqual(placedPulls([], prs, repo, null, "Project", overrides), []);
  assert.deepEqual(numbers(placedPulls(prs, prs, "different/repo", "source", null, overrides)), [1, 2, 3]);
});

test("project PR placements match whether the header has an emoji or not", () => {
  const pinned = { "org/repo#2": { project: "Other" } };
  assert.deepEqual(numbers(placedPulls([], prs, repo, null, "🧪 Other", pinned)), [2]);
  assert.deepEqual(numbers(placedPulls([], prs, repo, null, "Other", { "org/repo#2": { project: "🧪 Other" } })), [2]);
});

test("a placed PR outside cached results remains clickable and can load", () => {
  const overrides = { "org/repo#44": { space: "target" } };
  const [pending] = placedPulls([], [], repo, "target", null, overrides);
  assert.equal(pending.url, "https://github.com/Org/repo/pull/44");
  const loaded = { number: 44, title: "actual", state: "OPEN" };
  assert.deepEqual(placedPulls([], [loaded], repo, "target", null, overrides), [loaded]);
});

test("placement pruning waits for machine layouts and removes old merges", () => {
  const saved = { "org/repo#1": { space: "missing" }, "org/repo#2": { project: "P" }, "org/repo#3": { space: "present" } };
  const now = Date.parse("2026-11-30T00:00:00Z");
  const get = key => key.endsWith("#2") ? { mergedAt: "2026-10-01T00:00:00Z" } : null;
  assert.deepEqual(Object.keys(prunePullOverrides(saved, new Set(["present"]), false, get, now)), ["org/repo#1", "org/repo#3"]);
  assert.deepEqual(Object.keys(prunePullOverrides(saved, new Set(["present"]), true, get, now)), ["org/repo#3"]);
});

test("only top-level agents in the same repo and branch match, with focused then target space first", () => {
  const locations = [
    { terminal: "other", repo, branch: "second", space: "other", spaceName: "Other" },
    { terminal: "target", repo, branch: "second", space: "target", spaceName: "Target" },
    { terminal: "focused", repo, branch: "second", space: "focused", spaceName: "Focused" },
    { terminal: "child", repo, branch: "second", space: "focused", spaceName: "Focused" },
    { terminal: "wrong", repo: "org/unrelated", branch: "second", space: "focused", spaceName: "Focused" },
  ];
  const agents = locations.map(({ terminal, space }) => ({ address: terminal, space, title: terminal }));
  const terminals = locations.map(({ terminal }) => ({ address: terminal, parent: terminal === "child" ? "focused" : null }));
  assert.deepEqual(matchingAgents(prs[1], repo, locations, agents, terminals, "focused", "target").map(item => item.address), ["focused", "target", "other"]);
  assert.deepEqual(matchingAgents({}, repo, locations, agents, terminals, "focused", "target"), []);
});

test("repo paths stay on the target machine and worktree parsing handles unusual paths", () => {
  const locations = [
    { repo, root: "/local", machine: null, space: "a" },
    { repo, root: "/remote/other", machine: "remote", space: "b" },
    { repo, root: "/remote/target", machine: "remote", space: "c" },
  ];
  assert.equal(repoLocation(repo, locations, { id: "c", machine: "remote" }).root, "/remote/target");
  assert.equal(repoLocation(repo, locations, { id: "d", machine: "remote" }).root, "/remote/other");
  assert.equal(repoLocation(repo, locations, null).root, "/local");
  assert.equal(repoLocation(repo, locations, { machine: "offline" }), null);
  assert.equal(worktreeFor("worktree /gone\0branch refs/heads/second\0prunable gone\0\0worktree /ok\nname\0branch refs/heads/second\0\0", "second"), "/ok\nname");
  assert.equal(worktreeFor("worktree /repo\0branch refs/heads/main\0\0", "second"), null);
  assert.equal(newWorkstreamName("saje/cavm-pilot-eligibility-pr7"), "cavm-pilot-eligibility");
});
