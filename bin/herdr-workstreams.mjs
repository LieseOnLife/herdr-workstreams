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

const USAGE = `Usage: herdr-workstreams [here|ls] [--json] [--terminal <id>] [--file <path>]
       herdr-workstreams delete <name> [--machine <machine>]
       herdr-workstreams delete-project <name>

  here   (default) this terminal's workstream ($HC_TERMINAL_ID), its project, and its siblings
  ls     every workstream the sidebar shows, by project
  delete delete a workstream and its descendants, closing their tabs
  delete-project delete a project and its workstreams, closing their tabs
  --machine      machine for delete (default: local)
  --json         print JSON instead of text
  --terminal     look up another terminal (an agent or shell address, e.g. t7)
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
      lines.push(`  ${item.name} · ${statusWord(item.status)}`);
      for (const agent of item.agents) lines.push(`    ${agentLine(agent)}`);
      for (const pr of item.pulls) lines.push(`    ${pullLine(pr)}`);
    }
  }
  return lines.join("\n");
}

export async function deleteCommand(argv, env, out = console.log, err = console.error, nudge = spawnSync, project = false) {
  if (!argv[0] || argv[0].startsWith("--") || (argv.length !== 1 && !(!project && argv.length === 3 && argv[1] === "--machine" && argv[2] && !argv[2].startsWith("--")))) {
    err(USAGE); return 2;
  }
  const id = randomUUID(), dir = `${env.HERDR_APP_HOME || `${homedir()}/.config/herdr-app`}/data/workstreams/requests`;
  const requestPath = `${dir}/${id}.request.json`, tempPath = `${dir}/${id}.tmp`, resultPath = `${dir}/${id}.result.json`, loadingPath = `${dir}/${id}.loading.json`;
  try {
    await mkdir(dir, { recursive: true });
    const at = Date.now(), deadline = at + 10000;
    await writeFile(tempPath, JSON.stringify({ id, name: argv[0], machine: argv[2] ?? null, at, ...(project ? { kind: "project" } : {}) }), { flag: "wx", mode: 0o600 });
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
    if (project) {
      let loading = false;
      try { await readFile(loadingPath, "utf8"); loading = true; }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      if (loading) throw new Error("The workstreams sidebar is still loading its registry");
    }
    throw new Error("Timed out waiting for the workstreams sidebar");
  } catch (error) { err(error.message); return 1; }
  finally {
    await Promise.all([tempPath, requestPath, resultPath, loadingPath].map(path => unlink(path).catch(error => { if (error.code !== "ENOENT") throw error; })));
  }
}


export function main(argv, env, out = console.log, err = console.error) {
  if (argv[0] === "delete" || argv[0] === "delete-project") return deleteCommand(argv.slice(1), env, out, err, spawnSync, argv[0] === "delete-project");
  let command = "here", json = false, terminal = env.HC_TERMINAL_ID ?? "", file = defaultStateFile(env);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") json = true;
    else if (arg === "--terminal" && argv[i + 1]) terminal = argv[++i];
    else if (arg === "--file" && argv[i + 1]) file = argv[++i];
    else if (arg === "here" || arg === "ls") command = arg;
    else if (arg === "-h" || arg === "--help" || arg === "help") { out(USAGE); return 0; }
    else { err(`Unknown argument: ${arg}\n${USAGE}`); return 2; }
  }
  let snapshot;
  try { snapshot = JSON.parse(readFileSync(file, "utf8")); }
  catch (error) {
    err(`No sidebar snapshot at ${file} (${error.code ?? error.message}). It's written while the Herdr app shows the workstreams sidebar.`);
    return 2;
  }
  if (command === "ls") { out(json ? JSON.stringify(snapshot, null, 2) : formatList(snapshot)); return 0; }
  if (!terminal) { err("No terminal: run inside a Herdr terminal ($HC_TERMINAL_ID) or pass --terminal."); return 2; }
  const view = locate(snapshot, terminal);
  if (!view) { err(`Terminal ${terminal} isn't in a workstream the sidebar shows. Subagents are hidden; ask your parent agent.`); return 1; }
  out(json ? JSON.stringify(view, null, 2) : formatHere(view));
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = await main(process.argv.slice(2), process.env);
