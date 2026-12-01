import { projectLabel } from "./registry.js";

const sameProject = (a, b) => typeof a === "string" && typeof b === "string" && projectLabel(a) === projectLabel(b);
const sameRepo = (a, b) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
const machineOf = value => value || null;

export const pullKey = (repo, number) => `${repo.toLowerCase()}#${number}`;

export function overridesFor(overrides, space, project) {
  return Object.entries(overrides).flatMap(([key, placement]) => {
    const match = key.match(/^([^/#]+\/[^/#]+)#(\d+)$/);
    if (!match || !placement || typeof placement !== "object") return [];
    if (space ? placement.space !== space : !sameProject(placement.project, project)) return [];
    return [{ key, repo: match[1], number: Number(match[2]) }];
  });
}

// Explicit placements select a single PR, never its stack neighbors.
export function placedPulls(pulls, available, repo, space, project, overrides) {
  const result = new Map();
  for (const pr of pulls) {
    const placement = overrides[pullKey(repo, pr.number)];
    if (!placement || (space ? placement.space === space : sameProject(placement.project, project))) result.set(pr.number, pr);
  }
  for (const target of overridesFor(overrides, space, project)) {
    if (!sameRepo(repo, target.repo)) continue;
    const pr = available.find(item => item.number === target.number);
    result.set(target.number, pr ?? { number: target.number, title: "Loading pull request", state: "UNKNOWN", url: `https://github.com/${repo}/pull/${target.number}` });
  }
  return [...result.values()];
}

export function prunePullOverrides(overrides, spaceIds, layoutsReady, knownPull, now = Date.now()) {
  return Object.fromEntries(Object.entries(overrides).filter(([key, placement]) => {
    if (layoutsReady && placement?.space && !spaceIds.has(placement.space)) return false;
    const merged = Date.parse(knownPull(key)?.mergedAt ?? "");
    return !Number.isFinite(merged) || now - merged <= 30 * 86400000;
  }));
}

// A match must be both the same repository and branch; branch names aren't unique across repos.
export function matchingAgents(pr, repo, locations, agents, terminals, focusedSpace, targetSpace) {
  if (!pr.headRefName) return [];
  const terminalByAddress = new Map(terminals.map(terminal => [terminal.address, terminal]));
  const locationByTerminal = new Map(locations.filter(location => sameRepo(location.repo, repo) && location.branch === pr.headRefName)
    .map(location => [location.terminal, location]));
  return agents.flatMap((agent, index) => {
    const terminal = terminalByAddress.get(agent.address);
    const location = locationByTerminal.get(agent.address);
    if (!terminal || terminal.parent || !location) return [];
    const label = terminal.name || agent.pane_name || agent.title || agent.program?.name || agent.address;
    return [{ address: agent.address, label, space: location.spaceName, index,
      priority: location.space === focusedSpace ? 0 : location.space === targetSpace ? 1 : 2 }];
  }).sort((a, b) => a.priority - b.priority || a.index - b.index);
}

// tab.new runs on the space's machine. Never pass a path from a different machine.
export function repoLocation(repo, locations, space) {
  const machine = machineOf(space?.machine);
  const candidates = locations.filter(location => sameRepo(location.repo, repo) && location.root && machineOf(location.machine) === machine);
  return candidates.find(location => location.space === space?.id) ?? candidates[0] ?? null;
}

export function worktreeFor(output, branch) {
  // -z separates every field and each worktree record with NUL, including paths containing newlines.
  for (const record of output.split("\0\0")) {
    const fields = record.split("\0");
    if (fields.includes(`branch refs/heads/${branch}`) && !fields.some(field => field === "bare" || field.startsWith("prunable"))) {
      const path = fields.find(field => field.startsWith("worktree "));
      if (path) return path.slice(9);
    }
  }
  return null;
}
export function mainWorktree(output) {
  for (const record of output.split("\0\0")) {
    const fields = record.split("\0");
    if (fields.some(field => field === "bare" || field.startsWith("prunable"))) continue;
    const path = fields.find(field => field.startsWith("worktree "));
    if (path) return path.slice(9);
  }
  return null;
}


export function newWorkstreamName(branch) {
  return (branch ?? "").replace(/^saje\//i, "").replace(/-pr\d+$/i, "");
}

export function agentTask(pr, hasWorktree) {
  return `Work on PR #${pr.number} (${pr.url}), branch ${pr.headRefName}.${hasWorktree ? "" : " Create its worktree first per the git worktree rules."}`;
}
