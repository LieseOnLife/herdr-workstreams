import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../bin/herdr-workstreams.mjs";

const snapshot = {
  workstreams: [
    { space: "a", name: "Pooling: fallback", label: "fallback", project: "🎱 Pooling", parent: null, machine: null, status: "working", note: "/vault/fallback.md",
      agents: [{ address: "t1", label: "OMP", status: "working", glance: "" }], shells: [{ address: "t2", label: "zsh" }],
      pulls: [{ repo: "a/b", number: 7, title: "Fallback", url: "https://github.com/a/b/pull/7", branch: "saje/fallback", state: "🔴", threads: 0 }],
      tickets: [{ kind: "jira", key: "CLOUDA-1", url: "https://datadoghq.atlassian.net/browse/CLOUDA-1", status: "In Progress" },
        { kind: "openspec", name: "0003-x", path: "/dd/tasks.md", done: 2, total: 5 }] },
    { space: "b", name: "Pooling: metrics", label: "metrics", project: "🎱 Pooling", parent: null, machine: null, status: "urgent", note: null,
      agents: [{ address: "t3", label: "Pi", status: "urgent", glance: "🚨 creds expire" }], shells: [], pulls: [], tickets: [] },
    { space: "c", name: "Dentist forms", label: "Dentist forms", project: null, parent: null, machine: null, status: null, note: null, agents: [], shells: [], pulls: [], tickets: [] },
  ],
  projects: [{ name: "🎱 Pooling", note: "/vault/pooling.md", pulls: [], tickets: [] }],
};
const file = join(mkdtempSync(join(tmpdir(), "workstreams-cli-")), "state.json");
writeFileSync(file, JSON.stringify(snapshot));
const runCli = (argv, env = {}) => {
  const out = [], err = [];
  const code = main([...argv, "--file", file], env, line => out.push(line), line => err.push(line));
  return { code, out: out.join("\n"), err: err.join("\n") };
};

test("here shows this terminal's workstream, its chips, and what its siblings are doing", () => {
  const { code, out } = runCli([], { HC_TERMINAL_ID: "t2" });
  assert.equal(code, 0);
  assert.equal(out, [
    "Workstream: Pooling: fallback · working",
    "Project: 🎱 Pooling",
    "Note: /vault/fallback.md",
    "Agents:", "  OMP (t1) · working",
    "Shells:", "  zsh (t2)",
    "PRs:", "  🔴 a/b#7 Fallback [saje/fallback] https://github.com/a/b/pull/7",
    "Tickets:", "  CLOUDA-1 · In Progress https://datadoghq.atlassian.net/browse/CLOUDA-1", "  OpenSpec 0003-x: 2/5 tasks done /dd/tasks.md",
    "Other workstreams in 🎱 Pooling:", "  Pooling: metrics · needs you now", "    Pi (t3) · needs you now · 🚨 creds expire",
  ].join("\n"));
  const json = JSON.parse(runCli(["--json", "--terminal", "t3"]).out);
  assert.equal(json.workstream.space, "b");
  assert.deepEqual(json.siblings.map(item => item.space), ["a"]);
});

test("ls groups every workstream by project, tasks last", () => {
  const { code, out } = runCli(["ls"]);
  assert.equal(code, 0);
  assert.deepEqual(out.split("\n").filter(line => !line.startsWith(" ")), ["🎱 Pooling", "Tasks"]);
  assert.match(out, /  Dentist forms · no agents/);
});

test("missing terminal, unknown terminal, missing snapshot, and bad arguments fail plainly", () => {
  assert.equal(runCli([]).code, 2);
  const unknown = runCli(["--terminal", "t9"]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /t9 isn't in a workstream/);
  const missing = main(["--file", join(tmpdir(), "no-such-workstreams-state.json"), "ls"], {}, () => {}, () => {});
  assert.equal(missing, 2);
  assert.equal(runCli(["--bogus"]).code, 2);
});
