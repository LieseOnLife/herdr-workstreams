#!/usr/bin/env node
// Tells an agent where it sits in the Herdr workstreams sidebar: its workstream and project, the
// other workstreams in that project and what their agents are doing, and the PRs, tickets and
// OpenSpec progress the sidebar shows. Reads the snapshot the sidebar writes as it renders.
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const USAGE = `Usage: herdr-workstreams [here|ls] [--json] [--terminal <id>] [--file <path>]

  here   (default) this terminal's workstream ($HC_TERMINAL_ID), its project, and its siblings
  ls     every workstream the sidebar shows, by project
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

export function main(argv, env, out = console.log, err = console.error) {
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
  process.exitCode = main(process.argv.slice(2), process.env);
