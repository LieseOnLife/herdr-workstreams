const HOST = /^[a-z0-9][a-z0-9._-]*$/i;
const OWNER = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const REPO = /^[A-Za-z0-9._-]+$/;
const validRepo = (owner, repo) => OWNER.test(owner) && REPO.test(repo) && repo !== "." && repo !== "..";

function remoteParts(remote) {
  const match = remote.trim().match(/^(?:(https?|ssh):\/\/)?(?:[^@/]+@)?([^:/]+)(?::\d+)?[:/]([^/]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  return match && HOST.test(match[2]) && validRepo(match[3], match[4])
    ? { protocol: match[1]?.toLowerCase(), host: match[2].toLowerCase(), repo: `${match[3]}/${match[4]}` } : null;
}

export function githubRepo(remote, resolvedHost) {
  const parts = remoteParts(remote);
  return parts && (resolvedHost ?? parts.host).toLowerCase() === "github.com" ? parts.repo : null;
}

export function sshHost(remote) {
  const parts = remoteParts(remote);
  return parts && (!parts.protocol || parts.protocol === "ssh") && parts.host !== "github.com" ? parts.host : null;
}

export function linkedPulls(note) {
  return (note?.links ?? []).flatMap(url => {
    const match = url.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:[/?#].*)?$/i);
    return match && validRepo(match[1], match[2]) ? [{ repo: `${match[1]}/${match[2]}`, number: Number(match[3]), url }] : [];
  });
}

// Include the branch's ancestors and every open descendant, including forks in a stack.
export function stackFor(prs, branches, linked) {
  const byHead = new Map();
  for (const pr of prs) {
    if (!pr.headRefName) continue;
    const old = byHead.get(pr.headRefName);
    if (!old || (old.state !== "OPEN" && pr.state === "OPEN")) byHead.set(pr.headRefName, pr);
  }
  const byNumber = new Map(prs.map(pr => [pr.number, pr]));
  const selected = new Map();
  const visit = pr => {
    if (!pr || selected.has(pr.number)) return;
    // Mark first so malformed cyclic bases cannot recurse forever.
    selected.set(pr.number, null);
    visit(byHead.get(pr.baseRefName));
    selected.set(pr.number, pr);
    if (pr.headRefName) for (const child of prs) if (child.state === "OPEN" && child.baseRefName === pr.headRefName) visit(child);
  };
  for (const branch of branches) visit(byHead.get(branch));
  for (const link of linked) visit(byNumber.get(link.number) ?? { ...link, title: "Linked pull request", state: "UNKNOWN" });
  // Ancestors precede their children even when the walk began in the middle.
  const result = [], done = new Set(), visiting = new Set();
  const ordered = pr => {
    if (!pr || done.has(pr.number) || visiting.has(pr.number)) return;
    visiting.add(pr.number);
    const parent = byHead.get(pr.baseRefName);
    if (parent && selected.has(parent.number)) ordered(parent);
    visiting.delete(pr.number);
    done.add(pr.number);
    result.push(pr);
  };
  for (const pr of selected.values()) ordered(pr);
  return result;
}

const FAILED = ["FAILURE", "ERROR", "TIMED_OUT", "STARTUP_FAILURE", "ACTION_REQUIRED"];
const failedCheck = check => FAILED.includes(check?.conclusion || check?.state);

export function pullIcon(pr, threads = 0, stacked = false) {
  if (pr.state === "MERGED" || pr.mergedAt) return "✅";
  if (threads && pr.state !== "CLOSED") return "✍️";
  if (pr.isDraft) return "✏️";
  if (pr.reviewDecision === "CHANGES_REQUESTED") return "✍️";
  if ((pr.statusCheckRollup ?? []).some(failedCheck)) return "🔴";
  if (pr.reviewDecision === "REVIEW_REQUIRED") return "👀";
  if (pr.reviewDecision === "APPROVED") return "✓";
  if (pr.state === "OPEN" && stacked) return "⛓";
  return pr.state === "CLOSED" ? "×" : "·";
}

// What an open PR's agent should hear about: failed checks by name, review threads to answer,
// and a changes-requested review. Null when there's nothing.
export function pullProblems(pr, threads = 0) {
  if (pr.state !== "OPEN") return null;
  const failing = [...new Set((pr.statusCheckRollup ?? []).filter(failedCheck).map(check => check.name || check.context || "a check"))].sort();
  const changes = pr.reviewDecision === "CHANGES_REQUESTED";
  return failing.length || threads || changes ? { failing, threads, changes } : null;
}

// Only what got worse since the last nudge: a newly failed check, more threads, a new
// changes-requested review. A check that passed and fails again counts as new.
export function freshProblems(previous, current) {
  if (!current) return [];
  const fresh = [];
  const failing = current.failing.filter(name => !(previous?.failing ?? []).includes(name));
  if (failing.length) fresh.push(`${failing.length === 1 ? "check" : "checks"} ${failing.map(name => `"${name}"`).join(", ")} failed`);
  if (current.threads > (previous?.threads ?? 0)) fresh.push(`${current.threads} review ${current.threads === 1 ? "thread" : "threads"} to answer`);
  if (current.changes && !previous?.changes) fresh.push("changes requested");
  return fresh;
}

export function nudgeText(repo, pr, fresh) {
  return `Workstreams: ${repo}#${pr.number} (${pr.url}) needs attention: ${fresh.join("; ")}. Please take a look.`;
}

export function pullLabel(pr) {
  return pr.title?.match(/\bPR#\s*([0-9]+[a-z0-9.]*)/i)?.[1] ?? `#${pr.number}`;
}

// Who a PR is waiting on, from its icon, for the PRs tab's rows.
const WAITING = { "✅": "merged", "✍️": "you", "✏️": "draft", "🔴": "CI", "👀": "review", "✓": "approved", "⛓": "PR below", "×": "closed" };
export const pullWaiting = icon => WAITING[icon] ?? "";

// Count elapsed time on local weekdays, including daylight-saving transitions.
function workingMilliseconds(from, to, limit = Infinity) {
  let current = new Date(from).getTime(), end = new Date(to).getTime(), total = 0;
  while (current < end && total <= limit) {
    const day = new Date(current);
    const next = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime();
    if (day.getDay() !== 0 && day.getDay() !== 6) total += Math.min(next, end) - current;
    current = next;
  }
  return total;
}

export function workingHours(from, to) {
  return workingMilliseconds(from, to) / 3600000;
}

export function pullStage(pr, now = Date.now()) {
  const date = pr.mergedAt || (pr.state === "CLOSED" ? pr.closedAt : null);
  if (!date || (pr.state !== "MERGED" && pr.state !== "CLOSED" && !pr.mergedAt)) return "individual";
  const hours = workingMilliseconds(date, now, 96 * 3600000) / 3600000;
  return hours < 24 ? "individual" : hours <= 96 ? "folded" : "archived";
}

// Fourteen local calendar days, including daylight-saving changes; exactly 14 days stays current.
export function unfiledStale(pr, now = Date.now()) {
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() - 14);
  const updated = Date.parse(pr.updatedAt);
  return Number.isFinite(updated) && updated < cutoff.getTime();
}

export function pullSummary(pulls, threads, stacked) {
  const counts = { open: 0, "✍️": 0, "🔴": 0, "👀": 0, "✓": 0, "⛓": 0, "✏️": 0, "·": 0 };
  for (const pr of pulls) {
    if (pr.state !== "OPEN" && pr.state !== "UNKNOWN") continue;
    if (pr.state === "OPEN") counts.open++;
    counts[pullIcon(pr, threads[pr.number] ?? 0, stacked.has(pr.number))]++;
  }
  return [["open", "open"], ["✍️", "waiting on you"], ["🔴", "CI failing"], ["👀", "waiting for review"],
    ["✓", "approved"], ["⛓", "waiting on the PR below"], ["✏️", "draft"], ["·", "no status"]]
    .filter(([key]) => counts[key]).map(([key, label]) => `${counts[key]} ${label}`).join(" · ");
}
