#!/usr/bin/env node
// Tells an agent where it sits in the Herdr workstreams sidebar: its workstream and project, the
// other workstreams in that project and what their agents are doing, and the PRs, tickets and
// OpenSpec progress the sidebar shows. Reads the snapshot the sidebar writes as it renders.
import { readFileSync, realpathSync } from "node:fs";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const USAGE = `Usage: herdr-workstreams [here|ls|needs|tidy] [--json] [--file <path>]
       herdr-workstreams notifications [--unread] [--limit <n>] [--json] [--file <path>]
       herdr-workstreams rename <old> <new> [--project <project>] [--machine <machine>] [--json]
       herdr-workstreams move <name> --project <project> [--machine <machine>] [--json]
       herdr-workstreams new <name> [--machine <machine>] [--folder <path>] [--focus] [--json]
       herdr-workstreams mark-done <name> [--machine <machine>] [--json]
       herdr-workstreams open <name> [--machine <machine>] [--json]
       herdr-workstreams delete <name> [--machine <machine>] [--json]
       herdr-workstreams delete-project <name> [--json]
       herdr-workstreams help [command]

  here           (default) this terminal's workstream and its siblings
  ls             every workstream by project
  needs          agents and pull requests waiting on you
  notifications  notification history, newest first
  tidy           suggest explicit delete commands; never deletes
  rename         rename a workstream and its descendants
  move           move a workstream and its descendants to a project
  new            create a workstream without focusing it unless --focus is set
  mark-done      mark eligible agents in a workstream and its descendants done
  open           focus a workstream's first tab
  delete         delete a workstream and its descendants, closing their tabs
  delete-project delete a project and its workstreams, closing their tabs
  --machine      select a machine (default: local for named commands)
  --json         print JSON instead of text
  --terminal     look up another terminal for here (default: $HC_TERMINAL_ID)
  --file         read another snapshot (default: $HERDR_APP_HOME/workstreams-state.json)`;

export const defaultStateFile = env => `${env.HERDR_APP_HOME || `${homedir()}/.config/herdr-app`}/workstreams-state.json`;

export function locate(snapshot, terminal) {
  const workstream = snapshot.workstreams.find(item => item.agents.some(agent => agent.address === terminal)
    || item.shells.some(shell => shell.address === terminal));
  if (!workstream) return null;
  return {
    workstream,
    project: workstream.project ? snapshot.projects.find(project => project.name === workstream.project) ?? null : null,
    siblings: workstream.project ? snapshot.workstreams.filter(item => item !== workstream && item.project === workstream.project) : [],
  };
}

const statusWord = status => status === "urgent" ? "needs you now" : status === "blocked" ? "needs you" : status || "no agents";
const agentLine = agent => `${agent.label} (${agent.address}) · ${statusWord(agent.status)}${agent.glance ? ` · ${agent.glance}` : ""}`;
const pullLine = pr => `${pr.state} ${pr.repo}#${pr.number} ${pr.title ?? ""}${pr.branch ? ` [${pr.branch}]` : ""}${pr.threads ? ` · ${pr.threads} to answer` : ""} ${pr.url ?? ""}`.trimEnd();
const ticketLine = ticket => ticket.kind === "jira"
  ? `${ticket.key}${ticket.status ? ` · ${ticket.status}` : ""} ${ticket.url}`
  : `OpenSpec ${ticket.name}: ${ticket.path ? `${ticket.done}/${ticket.total} tasks done ${ticket.path}` : "no tasks.md found"}`;
const section = (title, items, line, indent = "  ") => items.length ? [title, ...items.map(item => indent + line(item))] : [];

export function formatHere({ workstream, project, siblings }) {
  return [
    `Workstream: ${workstream.name} · ${statusWord(workstream.status)}`,
    ...(workstream.project ? [`Project: ${workstream.project}`] : []),
    ...(workstream.parent ? [`Under: ${workstream.parent}`] : []),
    ...(workstream.note ? [`Note: ${workstream.note}`] : []),
    ...section("Agents:", workstream.agents, agentLine),
    ...section("Shells:", workstream.shells, shell => `${shell.label} (${shell.address})`),
    ...section("PRs:", workstream.pulls, pullLine),
    ...section("Tickets:", workstream.tickets, ticketLine),
    ...section("Project PRs:", project?.pulls ?? [], pullLine),
    ...section("Project tickets:", project?.tickets ?? [], ticketLine),
    ...(siblings.length ? [`Other workstreams in ${workstream.project}:`] : []),
    ...siblings.flatMap(item => [`  ${item.name} · ${statusWord(item.status)}`, ...item.agents.map(agent => `    ${agentLine(agent)}`),
      ...item.pulls.map(pr => `    ${pullLine(pr)}`)]),
  ].join("\n");
}

export function formatList(snapshot) {
  const lines = [], projects = new Map();
  for (const item of snapshot.workstreams) {
    const key = item.project ?? "";
    if (!projects.has(key)) projects.set(key, []);
    projects.get(key).push(item);
  }
  for (const [name, items] of [...projects].sort(([a], [b]) => (a === "") - (b === "") || a.localeCompare(b))) {
    lines.push(name || "Tasks");
    for (const item of items) {
      lines.push(`  ${item.name} · ${statusWord(item.status)}${item.machine && !(item.space === null && item.hadSpace === false) ? ` [${item.machine}]` : ""}`);
      for (const agent of item.agents) lines.push(`    ${agentLine(agent)}`);
      for (const pr of item.pulls) lines.push(`    ${pullLine(pr)}`);
    }
  }
  return lines.join("\n");
}

export async function requestCommand(request, env, out = console.log, err = console.error, nudge = spawnSync) {
  const id = randomUUID(), dir = `${env.HERDR_APP_HOME || `${homedir()}/.config/herdr-app`}/data/workstreams/requests`;
  const requestPath = `${dir}/${id}.request.json`, tempPath = `${dir}/${id}.tmp`, resultPath = `${dir}/${id}.result.json`, loadingPath = `${dir}/${id}.loading.json`;
  try {
    await mkdir(dir, { recursive: true });
    const at = Date.now(), deadline = at + 10000;
    await writeFile(tempPath, JSON.stringify({ id, ...request, at }), { flag: "wx", mode: 0o600 });
    await rename(tempPath, requestPath);
    const result = nudge("herdr-app", ["do", "workstreams.delete"], { env: { ...process.env, ...env }, encoding: "utf8", timeout: 5000 });
    if (result.error || result.status !== 0) throw new Error(result.error?.message || result.stderr?.trim() || "Could not contact Herdr");
    while (Date.now() < deadline) {
      let text;
      try { text = await readFile(resultPath, "utf8"); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      if (text !== undefined) {
        let response;
        try { response = JSON.parse(text); } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
        if (response) {
          if (!response.ok) { err(response.error); return 1; }
          out(JSON.stringify(response)); return 0;
        }
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    let loading = false;
    try { await readFile(loadingPath, "utf8"); loading = true; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (loading) throw new Error("The workstreams sidebar is still loading its registry");
    throw new Error("Timed out waiting for the workstreams sidebar");
  } catch (error) { err(error.message); return 1; }
  finally {
    await Promise.all([tempPath, requestPath, resultPath, loadingPath].map(path => unlink(path).catch(error => { if (error.code !== "ENOENT") throw error; })));
  }
}


export async function deleteCommand(argv, env, out = console.log, err = console.error, nudge = spawnSync, project = false) {
  if (!argv[0] || argv[0].startsWith("--") || (argv.length !== 1 && !(!project && argv.length === 3 && argv[1] === "--machine" && argv[2] && !argv[2].startsWith("--")))) {
    err(USAGE); return 2;
  }
  return requestCommand({ name: argv[0], machine: argv[2] ?? null, ...(project ? { kind: "project" } : {}) }, env, out, err, nudge);
}

const shellQuote = value => `'${value.replaceAll("'", "'\\''")}'`;

export function needs(snapshot, machine) {
  const agents = [], pulls = [], seen = new Set();
  const addPull = (pr, workstream, project, host) => {
    const key = `${pr.repo?.toLowerCase()}#${pr.number}`;
    if (!(pr.needsYou ?? (pr.state === "✍️")) || seen.has(key)) return;
    seen.add(key); pulls.push({ ...pr, workstream, project, machine: host });
  };
  for (const item of snapshot.workstreams) {
    if (item.archived || (machine !== undefined && item.machine !== machine)) continue;
    for (const agent of item.agents) if (["urgent", "blocked", "checked"].includes(agent.status)) agents.push({ name: agent.label, workstream: item.name, machine: item.machine, status: agent.status, glance: agent.glance, address: agent.address });
    for (const pr of item.pulls) addPull(pr, item.name, item.project, item.machine);
  }
  if (machine === undefined) {
    for (const project of snapshot.projects) if (!project.archived) for (const pr of project.pulls) addPull(pr, null, project.name, null);
    for (const pr of snapshot.unfiledPulls ?? []) addPull(pr, null, null, null);
  }
  return { agents, pulls };
}

export function tidy(snapshot, machine, now = Date.now()) {
  const children = new Set(), occupied = new Set(), result = [];
  for (const item of snapshot.workstreams) {
    if (item.parent) children.add(JSON.stringify([item.project, item.parent]));
    if (item.project) occupied.add(item.project);
  }
  for (const item of snapshot.workstreams) {
    if ((machine !== undefined && item.machine !== machine) || item.offline || item.archived || item.deleteSafe !== true) continue;
    let reason;
    if (item.space === null && item.hadSpace === false && !children.has(JSON.stringify([item.project, item.name]))) reason = "Never had a space and has no descendants";
    else if (!item.space && item.hadSpace && Number.isFinite(item.closedAt) && now - item.closedAt >= 14 * 86400000) reason = "No space for at least 14 days";
    else if (item.tabs === 0 && item.pulls.length && item.pulls.every(pr => pr.state === "✅" || pr.state === "×")) reason = "No tabs and all PRs are merged or closed";
    if (reason && item.project) result.push({ name: item.name, machine: item.machine, reason, command: `herdr-workstreams delete ${shellQuote(item.name)}${item.machine ? ` --machine ${shellQuote(item.machine)}` : ""}` });
  }
  if (machine === undefined) for (const project of snapshot.projects) if (project.shown !== false && !project.archived && !occupied.has(project.name) && !project.pulls.length && !project.hasLinkedPulls) result.push({ name: project.name, reason: "Empty project", command: `herdr-workstreams delete-project ${shellQuote(project.name)}` });
  return result;
}

export function main(argv, env, out = console.log, err = console.error) {
  const commands = new Set(["here", "ls", "needs", "notifications", "tidy", "rename", "move", "new", "mark-done", "open", "delete", "delete-project", "help"]);
  const values = new Set(["--machine", "--project", "--folder", "--terminal", "--file", "--limit"]), flags = new Set(["--json", "--focus", "--unread", "--help", "-h"]);
  const options = {}, positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i], equals = arg.indexOf("="), option = equals < 0 ? arg : arg.slice(0, equals);
    if (values.has(option)) {
      const value = equals < 0 ? argv[++i] : arg.slice(equals + 1);
      if (!value || value.startsWith("--") || Object.hasOwn(options, option)) { err(USAGE); return 2; }
      options[option] = value;
    } else if (flags.has(arg)) options[arg] = true;
    else if (arg.startsWith("-")) { err(`Unknown argument: ${arg}\n${USAGE}`); return 2; }
    else positional.push(arg);
  }
  const command = positional.length && commands.has(positional[0]) ? positional.shift() : positional.length ? null : "here";
  if (!command) { err(`Unknown command: ${positional[0]}\n${USAGE}`); return 2; }
  if (command === "help" || options["--help"] || options["-h"]) {
    if (command === "help" && (positional.length > 1 || (positional.length && !commands.has(positional[0])))) { err(USAGE); return 2; }
    out(options["--json"] ? JSON.stringify({ usage: USAGE }) : USAGE); return 0;
  }
  const allowed = {
    here: ["--json", "--terminal", "--file", "--machine"], ls: ["--json", "--file", "--machine"], needs: ["--json", "--file", "--machine"], tidy: ["--json", "--file", "--machine"],
    notifications: ["--json", "--file", "--unread", "--limit"], rename: ["--json", "--machine", "--project"], move: ["--json", "--machine", "--project"],
    new: ["--json", "--machine", "--folder", "--focus"], "mark-done": ["--json", "--machine"], open: ["--json", "--machine"], delete: ["--json", "--machine"], "delete-project": ["--json"],
  };
  const count = command === "rename" ? 2 : ["move", "new", "mark-done", "open", "delete", "delete-project"].includes(command) ? 1 : 0;
  if (positional.length !== count || positional.some(value => !value.trim()) || Object.keys(options).some(key => !allowed[command].includes(key)) || (command === "move" && !options["--project"]) || (options["--limit"] !== undefined && (!/^[1-9]\d*$/.test(options["--limit"]) || !Number.isSafeInteger(Number(options["--limit"]))))) { err(USAGE); return 2; }
  if (count) return requestCommand({ kind: command === "delete-project" ? "project" : command, name: positional[0], machine: options["--machine"] ?? null,
    ...(command === "rename" ? { newName: positional[1] } : {}), ...(options["--project"] ? { project: options["--project"] } : {}),
    ...(options["--folder"] ? { folder: options["--folder"] } : {}), ...(command === "new" ? { focus: Boolean(options["--focus"]) } : {}) }, env, out, err);
  const file = options["--file"] ?? defaultStateFile(env), json = Boolean(options["--json"]), machine = options["--machine"];
  let snapshot;
  try { snapshot = JSON.parse(readFileSync(file, "utf8")); }
  catch (error) { err(`No sidebar snapshot at ${file} (${error.code ?? error.message}). It's written while the Herdr app shows the workstreams sidebar.`); return 2; }
  if (command === "ls") {
    const result = machine === undefined ? snapshot : { ...snapshot, workstreams: snapshot.workstreams.filter(item => item.machine === machine) };
    out(json ? JSON.stringify(result, null, 2) : formatList(result)); return 0;
  }
  if (command === "needs") {
    const result = needs(snapshot, machine);
    out(json ? JSON.stringify(result, null, 2) : [...result.agents.map(agent => `${agent.name} (${agent.address}) · ${statusWord(agent.status)} · ${agent.workstream} · ${agent.machine ?? "local"}${agent.glance ? ` · ${agent.glance}` : ""}`), ...result.pulls.map(pr => `${pullLine(pr)} · ${pr.workstream ?? pr.project ?? "No workstream"}`)].join("\n")); return 0;
  }
  if (command === "notifications") {
    const result = [...(snapshot.notifications ?? [])].filter(item => !options["--unread"] || !item.read).sort((a, b) => b.at - a.at).slice(0, options["--limit"] ? Number(options["--limit"]) : undefined).map(({ title, body, details, at, read }) => ({ title, body, details, at, read }));
    out(json ? JSON.stringify(result, null, 2) : result.map(item => `${new Date(item.at).toISOString()} · ${item.read ? "read" : "unread"} · ${item.title}\n  ${item.body}${item.details ? `\n  ${JSON.stringify(item.details)}` : ""}`).join("\n")); return 0;
  }
  if (command === "tidy") { const result = tidy(snapshot, machine); out(json ? JSON.stringify(result, null, 2) : result.map(item => `${item.name} · ${item.reason}\n  ${item.command}`).join("\n")); return 0; }
  const terminal = options["--terminal"] ?? env.HC_TERMINAL_ID ?? "";
  if (!terminal) { err("No terminal: run inside a Herdr terminal ($HC_TERMINAL_ID) or pass --terminal."); return 2; }
  const view = locate(snapshot, terminal);
  if (!view || (machine !== undefined && view.workstream.machine !== machine)) { err(`Terminal ${terminal} isn't in a workstream the sidebar shows. Subagents are hidden; ask your parent agent.`); return 1; }
  out(json ? JSON.stringify(view, null, 2) : formatHere(view));
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = await main(process.argv.slice(2), process.env);
