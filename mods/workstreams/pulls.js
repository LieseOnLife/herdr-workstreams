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
    for (const child of prs) if (child.state === "OPEN" && child.baseRefName === pr.headRefName) visit(child);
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

export function pullIcon(pr, threads = 0) {
  if (pr.state === "MERGED" || pr.mergedAt) return "✅";
  if (threads && pr.state !== "CLOSED") return "✍️";
  if (pr.isDraft) return "✏️";
  if (pr.reviewDecision === "CHANGES_REQUESTED") return "✍️";
  if ((pr.statusCheckRollup ?? []).some(check => ["FAILURE", "ERROR", "TIMED_OUT", "STARTUP_FAILURE", "ACTION_REQUIRED"].includes(check.conclusion || check.state))) return "🔴";
  if (pr.reviewDecision === "REVIEW_REQUIRED") return "👀";
  if (pr.reviewDecision === "APPROVED") return "✓";
  return pr.state === "CLOSED" ? "×" : "·";
}
