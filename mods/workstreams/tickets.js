// Jira tickets and OpenSpec changes a workstream's note points at, shown as chips under its agents.
const JIRA = /^https:\/\/[a-z0-9-]+\.atlassian\.net\/browse\/([A-Z][A-Z0-9_]*-\d+)(?:[/?#].*)?$/i;

// The note's own `link` (the Jira ticket on a task note) and any Jira URLs in `herdr_links`.
export function ticketsFor(note) {
  const tickets = new Map();
  for (const value of [note?.link, ...(note?.links ?? [])]) {
    const url = typeof value === "string" ? value.trim() : "";
    const match = url.match(JIRA);
    if (match && !tickets.has(match[1].toUpperCase())) tickets.set(match[1].toUpperCase(), { key: match[1].toUpperCase(), url });
  }
  return [...tickets.values()];
}

// The change folder a `herdr_openspec` value names, without a trailing slash or `/tasks.md`.
export const openspecPath = value => String(value ?? "").trim().replace(/\/tasks\.md$/i, "").replace(/\/+$/, "");

// `herdr_openspec` names a change folder: absolute, under ~, or relative to one of the repo roots
// (`dd-source/openspec/changes/x` → `~/dd/dd-source/openspec/changes/x`). Candidates in root order.
export function openspecCandidates(value, roots, home) {
  const path = openspecPath(value);
  if (!path) return [];
  if (path === "~" || path.startsWith("~/")) return [home + path.slice(1)];
  if (path.startsWith("/")) return [path];
  return roots.map(root => `${root.replace(/\/+$/, "")}/${path}`);
}

// Checkbox tasks in a tasks.md, outside fenced code.
export function specProgress(text) {
  let done = 0, total = 0, fenced = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(line)) { fenced = !fenced; continue; }
    const match = !fenced && line.match(/^\s*[-*]\s+\[([ xX])\]/);
    if (!match) continue;
    total++;
    if (match[1] !== " ") done++;
  }
  return { done, total };
}

// The status name from `acli jira workitem view KEY --fields status --json`.
export function jiraStatus(json) {
  let data;
  try { data = JSON.parse(json); } catch { return null; }
  const status = data?.fields?.status?.name ?? data?.status?.name ?? data?.status;
  return typeof status === "string" && status.trim() ? status.trim().slice(0, 40) : null;
}
