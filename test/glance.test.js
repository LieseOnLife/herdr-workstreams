import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { agentStatus, publishedGlance, screenGlance, sessionGlance, sessionPath } from "../mods/workstreams/glance.js";

const modules = {
  "gpui-kit": 'export class View {}\nexport const div = () => {}, svg = () => {}',
  "gpui-base": 'export const v_flex = () => {}, h_flex = () => {}, InputState = {}, Input = {}, Scrollbar = {}, v_virtual_list = () => {}, VirtualListScrollHandle = {}',
  herdr: `
    const state = () => globalThis.__glanceTest;
    export const layoutOptions = () => ({});
    export const terminals = () => state().terminals;
    export const hc = async (...args) => { state().reads.push(args); return state().result; };
    export const exec = async (...args) => { state().execs.push(args); return state().result; };
    export const agents = () => {}, appHome = () => {}, checking = () => {}, focused = () => {}, home = () => {}, layout = () => {}, machines = () => {}, nextCommand = () => {}, panes = () => {}, props = () => {}, readTextFile = () => {}, run = () => {}, setAgentOrder = () => {}, setBadge = () => {}, setShared = () => {}, settings = () => {}, shared = () => {}, spaces = () => {}, theme = () => {}, watchFolder = () => {}, window = () => {}, closeOverlay = () => {}, notify = () => {}, openOverlay = () => {}, writeTextFile = () => {};
  `,
};
registerHooks({ resolve(specifier, context, next) {
  if (modules[specifier]) return { url: `data:text/javascript,${encodeURIComponent(modules[specifier])}`, shortCircuit: true };
  return next(specifier, context);
} });
const { default: Workstreams } = await import("../mods/workstreams/main.js");

function fixture(terminal) {
  const state = { terminals: [terminal], reads: [], execs: [], result: { code: 0, stdout: "※ recap: Progress made\n──────────\n> input\n──────────\n", stderr: "" } };
  globalThis.__glanceTest = state;
  const sidebar = Object.create(Workstreams.prototype);
  sidebar.glances = {};
  sidebar.jobs = [];
  sidebar.enqueue = (key, job) => sidebar.jobs.push({ key, job });
  return { state, sidebar };
}

test("an agent that finished on a question or parked needs you, whatever Herdr calls it", () => {
  const glance = line => ({ labels: { "workstreams.glance": line } });
  const asking = glance(" ❓ Want me to merge #13?");
  const said = glance("Merged #13.");
  for (const [status, terminal, expected] of [["done", asking, "blocked"], ["idle", asking, "blocked"], ["working", asking, "working"],
    ["blocked", asking, "blocked"], ["done", said, "done"], ["idle", said, "idle"], ["done", { labels: {} }, "done"], ["idle", undefined, "idle"],
    ["done", glance("🅿️ parked: pr3 waits on 1Password · needs you: 2"), "blocked"],
    ["idle", glance("✅ done: pr8a opened · needs you: 1"), "blocked"],
    ["done", glance("✅ done: pr8a opened · needs you: 0"), "done"],
    ["done", glance("✅ done: pr8a opened · Needs you: 1"), "blocked"],
    ["done", glance(`🔁 working: ${"x".repeat(150)} · needs you: 3`), "blocked"],
    ["done", glance("✅ done: the sidebar now says needs you when an agent asks"), "done"]])
    assert.equal(agentStatus({ status }, terminal), expected, `${status} ${JSON.stringify(terminal)}`);
});

test("an urgent glance outranks needs you while the agent isn't working", () => {
  const glance = line => ({ labels: { "workstreams.glance": line } });
  for (const [status, terminal, expected] of [["done", glance("🚨 urgent: prod creds expire in 10 min"), "urgent"],
    ["idle", glance("❗ The deploy is half rolled out"), "urgent"], ["blocked", glance("🚨 Approve the rollback?"), "urgent"],
    ["done", glance("✅ done: rollback ready · needs you now"), "urgent"], ["working", glance("🚨 still going"), "working"],
    ["done", glance("✅ done: noted the 🚨 from yesterday"), "done"], ["done", glance("❓ Merge? · needs you: 1"), "blocked"]])
    assert.equal(agentStatus({ status }, terminal), expected, `${status} ${JSON.stringify(terminal)}`);
});

test("published labels are preferred, including an intentionally empty glance", () => {
  assert.equal(publishedGlance({ labels: { "workstreams.glance": " ❓ Continue? " } }), "❓ Continue?");
  assert.equal(publishedGlance({ labels: { "workstreams.glance": "" } }), "");
  assert.equal(publishedGlance({ labels: {} }), null);
  assert.equal(publishedGlance({ labels: { "workstreams.glance": "x".repeat(150) } }).length, 140);
  const terminal = { address: "t1", labels: { "workstreams.glance": "Ready" } };
  const { state, sidebar } = fixture(terminal);
  sidebar.glances.t1 = { line: "stale" };
  sidebar.requestGlance({ address: "t1", status: "working" }, terminal, null);
  assert.deepEqual(sidebar.jobs, []);
  assert.equal(sidebar.glances.t1, undefined);
  assert.deepEqual(state.reads, []);
  assert.deepEqual(state.execs, []);
});

test("a published label cancels a queued fallback before it reads the terminal", async () => {
  const terminal = { address: "t1", labels: {} };
  const { state, sidebar } = fixture(terminal);
  sidebar.requestGlance({ address: "t1", status: "blocked" }, terminal, null);
  assert.equal(sidebar.jobs.length, 1);
  terminal.labels["workstreams.glance"] = "❓ Continue?";
  await sidebar.jobs[0].job();
  assert.deepEqual(state.reads, []);
  assert.deepEqual(state.execs, []);
});

test("without a label the conservative screen recap is read", async () => {
  const terminal = { address: "t1", labels: {} };
  const { state, sidebar } = fixture(terminal);
  sidebar.requestGlance({ address: "t1", status: "working" }, terminal, null);
  await sidebar.jobs[0].job();
  assert.deepEqual(state.reads, [[['read', '--lines', '0', 't1']]]);
  assert.equal(sidebar.glances.t1.line, "Progress made");
  assert.equal(screenGlance("※ recap: old\nnew output\n──────────\ninput\n──────────"), "");
});

test("a published session path selects its session file for fallback", async () => {
  const terminal = { address: "t1", labels: { "omp.session": "/tmp/session.jsonl" } };
  const { state, sidebar } = fixture(terminal);
  state.result.stdout = JSON.stringify({ type: "message", message: { role: "assistant", content: "Latest reply" } });
  sidebar.requestGlance({ address: "t1", status: "done" }, terminal, null);
  await sidebar.jobs[0].job();
  assert.equal(state.execs[0][0], "tail");
  assert.deepEqual(state.execs[0][1], ["-n", "200", "/tmp/session.jsonl"]);
  assert.equal(sidebar.glances.t1.line, "Latest reply");
  assert.equal(sessionPath({ labels: { "omp.session": "relative.jsonl" } }), null);
  assert.equal(sessionGlance(`${state.result.stdout}\n${JSON.stringify({ type: "message", message: { role: "user", content: "next" } })}`), "");
});
