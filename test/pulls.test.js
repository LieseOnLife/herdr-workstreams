import test from "node:test";
import assert from "node:assert/strict";
import { pullIcon, pullLabel, pullStage, pullSummary, unfiledStale, workingHours } from "../mods/workstreams/pulls.js";

const local = (day, hour = 0) => new Date(2026, 10, day, hour);

test("working hours count weekdays and skip the local weekend", () => {
  assert.equal(workingHours(local(24, 9), local(24, 17)), 8);
  assert.equal(workingHours(local(27, 15), local(30, 10)), 19);
  assert.equal(workingHours(local(28, 12), local(29, 12)), 0);
  assert.equal(workingHours(local(30, 10), local(27, 15)), 0);
});

test("merged and closed pulls move through working-hour stages", () => {
  const merged = { state: "MERGED", mergedAt: local(27, 15).toISOString() };
  assert.equal(pullStage(merged, local(30, 10)), "individual");
  assert.equal(pullStage(merged, local(30, 15)), "folded");
  assert.equal(pullStage(merged, new Date(2026, 11, 3, 15)), "folded");
  assert.equal(pullStage(merged, new Date(2026, 11, 3, 16)), "archived");
  assert.equal(pullStage({ state: "CLOSED", closedAt: merged.mergedAt }, local(30, 15)), "folded");
  assert.equal(pullStage({ state: "CLOSED" }, new Date(2027, 0, 1)), "individual");
  assert.equal(pullStage({ state: "OPEN" }, new Date(2027, 0, 1)), "individual");
});

test("unfiled archive starts after fourteen local calendar days", () => {
  const now = new Date(2026, 11, 3, 12).getTime();
  assert.equal(unfiledStale({ updatedAt: new Date(2026, 10, 19, 12).toISOString() }, now), false);
  assert.equal(unfiledStale({ updatedAt: new Date(2026, 10, 19, 11, 59).toISOString() }, now), true);
  assert.equal(unfiledStale({ updatedAt: "invalid" }, now), false);
});

test("labels use stack positions when present", () => {
  assert.equal(pullLabel({ number: 1, title: "CAVM - PR#8.1: detail" }), "8.1");
  assert.equal(pullLabel({ number: 2, title: "CAVM - PR#9b.3: detail" }), "9b.3");
  assert.equal(pullLabel({ number: 3, title: "CAVM - pr# 7a: detail" }), "7a");
  assert.equal(pullLabel({ number: 4, title: "No position" }), "#4");
});

test("stacked is the fallback after all actionable statuses", () => {
  const pr = { state: "OPEN" };
  assert.equal(pullIcon(pr, 0, true), "⛓");
  assert.equal(pullIcon(pr, 1, true), "✍️");
  assert.equal(pullIcon({ ...pr, isDraft: true }, 0, true), "✏️");
  assert.equal(pullIcon({ ...pr, reviewDecision: "CHANGES_REQUESTED" }, 0, true), "✍️");
  assert.equal(pullIcon({ ...pr, statusCheckRollup: [{ conclusion: "FAILURE" }] }, 0, true), "🔴");
  assert.equal(pullIcon({ ...pr, reviewDecision: "REVIEW_REQUIRED" }, 0, true), "👀");
  assert.equal(pullIcon({ ...pr, reviewDecision: "APPROVED" }, 0, true), "✓");
  assert.equal(pullIcon({ state: "CLOSED" }, 0, true), "×");
});

test("summary counts only nonzero statuses in the specified order", () => {
  const prs = [
    { number: 1, state: "OPEN" },
    { number: 2, state: "OPEN", statusCheckRollup: [{ conclusion: "FAILURE" }] },
    { number: 3, state: "OPEN", reviewDecision: "REVIEW_REQUIRED" },
    { number: 4, state: "OPEN", reviewDecision: "APPROVED" },
    { number: 5, state: "OPEN" },
    { number: 6, state: "OPEN", isDraft: true },
    { number: 7, state: "OPEN" },
    { number: 8, state: "MERGED" },
  ];
  assert.equal(pullSummary(prs, { 1: 2 }, new Set([1, 5])),
    "7 open · 1 waiting on you · 1 CI failing · 1 waiting for review · 1 approved · 1 waiting on the PR below · 1 draft · 1 no status");
  assert.equal(pullSummary([prs[3]], {}, new Set()), "1 open · 1 approved");
});
