import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { deleteCommand, main } from "../bin/herdr-workstreams.mjs";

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

test("checked workstreams and agents are preserved in JSON and text", () => {
  const path = join(mkdtempSync(join(tmpdir(), "workstreams-checked-")), "state.json");
  const checked = { ...snapshot.workstreams[0], status: "checked", agents: [{ ...snapshot.workstreams[0].agents[0], status: "checked" }] };
  writeFileSync(path, JSON.stringify({ ...snapshot, workstreams: [checked] }));
  let out = "";
  assert.equal(main(["--json", "--terminal", "t1", "--file", path], {}, line => { out = line; }), 0);
  assert.equal(JSON.parse(out).workstream.status, "checked");
  assert.equal(JSON.parse(out).workstream.agents[0].status, "checked");
  assert.equal(main(["--terminal", "t1", "--file", path], {}, line => { out = line; }), 0);
  assert.match(out, /OMP \(t1\) · checked/);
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

test("delete CLI sends a request and reports the sidebar result", async () => {
  const home = mkdtempSync(join(tmpdir(), 'workstreams-delete-')), dir = join(home, 'data/workstreams/requests');
  const out = [], err = [];
  const nudge = (command, args) => {
    assert.equal(command, 'herdr-app');
    assert.deepEqual(args, ['do', 'workstreams.delete']);
    const request = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]), 'utf8'));
    assert.equal(request.name, 'P: a');
    assert.equal(request.machine, 'ws');
    writeFileSync(join(dir, `${request.id}.result.json`), JSON.stringify({ ok: true, deleted: ['P: a'], tabsClosed: 1 }));
    return { status: 0 };
  };
  assert.equal(await deleteCommand(['P: a', '--machine', 'ws'], { HERDR_APP_HOME: home }, value => out.push(value), value => err.push(value), nudge), 0);
  assert.deepEqual(JSON.parse(out[0]), { ok: true, deleted: ['P: a'], tabsClosed: 1 });
  assert.deepEqual(readdirSync(dir), []);
  const failure = (_command, _args) => {
    const request = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]), 'utf8'));
    writeFileSync(join(dir, `${request.id}.result.json`), JSON.stringify({ ok: false, error: 'Unknown workstream' }));
    return { status: 0 };
  };
  assert.equal(await deleteCommand(['missing'], { HERDR_APP_HOME: home }, () => {}, value => err.push(value), failure), 1);
  assert.match(err.at(-1), /Unknown workstream/);
  assert.deepEqual(readdirSync(dir), []);
});

test("delete-project CLI sends project requests and reports success and errors", async () => {
  const home = mkdtempSync(join(tmpdir(), 'workstreams-delete-project-')), dir = join(home, 'data/workstreams/requests');
  const out = [], errors = [];
  for (const response of [{ ok: true, deleted: ['P: a'], tabsClosed: 1 }, { ok: false, error: 'Unknown project: missing' }, { ok: false, error: "ws is offline; delete it once it's back" }]) {
    const nudge = (command, args) => {
      assert.equal(command, 'herdr-app');
      assert.deepEqual(args, ['do', 'workstreams.delete']);
      const request = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]), 'utf8'));
      assert.equal(request.kind, 'project');
      assert.equal(request.name, 'P');
      assert.equal(request.machine, null);
      writeFileSync(join(dir, `${request.id}.result.json`), JSON.stringify(response));
      return { status: 0 };
    };
    assert.equal(await deleteCommand(['P'], { HERDR_APP_HOME: home }, value => out.push(value), value => errors.push(value), nudge, true), response.ok ? 0 : 1);
    assert.deepEqual(readdirSync(dir), []);
  }
  assert.deepEqual(JSON.parse(out[0]), { ok: true, deleted: ['P: a'], tabsClosed: 1 });
  assert.deepEqual(errors, ['Unknown project: missing', "ws is offline; delete it once it's back"]);
  assert.equal(await main(['delete-project', 'P', '--machine', 'ws'], { HERDR_APP_HOME: home }, () => {}, () => {}), 2);
});

test("delete-project executable dispatches success, unknown and offline results", () => {
  const home = mkdtempSync(join(tmpdir(), 'workstreams-project-executable-'));
  const program = join(home, 'herdr-app');
  writeFileSync(program, `#!${process.execPath}\nconst fs = require('node:fs');\nconst dir = process.env.HERDR_APP_HOME + '/data/workstreams/requests';\nconst file = fs.readdirSync(dir).find(name => name.endsWith('.request.json'));\nconst request = JSON.parse(fs.readFileSync(dir + '/' + file, 'utf8'));\nif (request.kind !== 'project') process.exit(2);\nconst result = request.name === 'P' ? { ok: true, deleted: [], tabsClosed: 0 } : { ok: false, error: request.name === 'missing' ? 'Unknown project: missing' : "ws is offline; delete it once it's back" };\nfs.writeFileSync(dir + '/' + request.id + '.result.json', JSON.stringify(result));\n`, { mode: 0o755 });
  const cli = fileURLToPath(new URL('../bin/herdr-workstreams.mjs', import.meta.url));
  const run = name => spawnSync(process.execPath, [cli, 'delete-project', name], { env: { ...process.env, HERDR_APP_HOME: home, PATH: `${home}:${process.env.PATH}` }, encoding: 'utf8' });
  const success = run('P');
  assert.equal(success.status, 0);
  assert.equal(JSON.parse(success.stdout).ok, true);
  const unknown = run('missing');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown project/);
  const offline = run('offline');
  assert.equal(offline.status, 1);
  assert.match(offline.stderr, /ws is offline/);
});

test("delete CLI exits non-zero and reports the offline refusal", async () => {
  const home = mkdtempSync(join(tmpdir(), 'workstreams-delete-offline-')), dir = join(home, 'data/workstreams/requests'), errors = [];
  const nudge = () => {
    const request = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]), 'utf8'));
    writeFileSync(join(dir, `${request.id}.result.json`), JSON.stringify({ ok: false, error: "ws is offline; delete it once it's back" }));
    return { status: 0 };
  };
  assert.equal(await deleteCommand(['P: a', '--machine', 'ws'], { HERDR_APP_HOME: home }, () => {}, error => errors.push(error), nudge), 1);
  assert.deepEqual(errors, ["ws is offline; delete it once it's back"]);
  assert.deepEqual(readdirSync(dir), []);
});

test("delete CLI reports nudge failures, including empty stderr, and cleans its files", async () => {
  const home = mkdtempSync(join(tmpdir(), 'workstreams-delete-error-')), dir = join(home, 'data/workstreams/requests'), errors = [];
  assert.equal(await deleteCommand(['P: a'], { HERDR_APP_HOME: home }, () => {}, error => errors.push(error), () => ({ status: 1, stderr: '' })), 1);
  assert.equal(errors[0], 'Could not contact Herdr');
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(await deleteCommand(['P: a'], { HERDR_APP_HOME: home }, () => {}, error => errors.push(error), () => ({ error: new Error('missing executable') })), 1);
  assert.equal(errors[1], 'missing executable');
  assert.deepEqual(readdirSync(dir), []);
});

test("delete CLI expires relative to request creation and removes its request", async t => {
  const home = mkdtempSync(join(tmpdir(), 'workstreams-delete-timeout-')), dir = join(home, 'data/workstreams/requests'), errors = [];
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const nudge = () => { now += 10000; return { status: 0 }; };
  assert.equal(await deleteCommand(['P: a'], { HERDR_APP_HOME: home }, () => {}, error => errors.push(error), nudge), 1);
  assert.match(errors[0], /Timed out/);
  assert.deepEqual(readdirSync(dir), []);
});

test("project CLI waits until its deadline and reports a loading registry", async t => {
  const home = mkdtempSync(join(tmpdir(), 'workstreams-project-loading-')), dir = join(home, 'data/workstreams/requests'), errors = [];
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const nudge = () => {
    const request = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]), 'utf8'));
    writeFileSync(join(dir, `${request.id}.loading.json`), '');
    now += 10000;
    return { status: 0 };
  };
  assert.equal(await deleteCommand(['P'], { HERDR_APP_HOME: home }, () => {}, error => errors.push(error), nudge, true), 1);
  assert.match(errors[0], /sidebar.*still loading/i);
  assert.equal(now, 11000);
  assert.deepEqual(readdirSync(dir), []);
});

test("delete CLI waits for a partially written result", async () => {
  const home = mkdtempSync(join(tmpdir(), 'workstreams-delete-partial-')), dir = join(home, 'data/workstreams/requests'), output = [], errors = [];
  const nudge = () => {
    const names = readdirSync(dir);
    assert.equal(names.length, 1);
    assert.match(names[0], /\.request\.json$/);
    const request = JSON.parse(readFileSync(join(dir, names[0]), 'utf8'));
    const path = join(dir, `${request.id}.result.json`);
    writeFileSync(path, '{"ok":');
    setTimeout(() => writeFileSync(path, JSON.stringify({ ok: true, deleted: ['P: a'], tabsClosed: 0 })), 5);
    return { status: 0 };
  };
  assert.equal(await deleteCommand(['P: a'], { HERDR_APP_HOME: home }, line => output.push(line), line => errors.push(line), nudge), 0);
  assert.equal(JSON.parse(output[0]).ok, true);
  assert.deepEqual(errors, []);
  assert.deepEqual(readdirSync(dir), []);
});
