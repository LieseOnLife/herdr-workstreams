import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { agents, appHome, checking, exec, focused, hc, home, layout, layoutOptions, machines, nextCommand, notify, panes, props, readTextFile, run, setAgentOrder, setBadge, setShared, settings, shared, spaces, terminals, theme, watchFolder, window, writeTextFile } from "herdr";
import { EMOJI, STATUS_RANK, adjacentSpace, agentLink, blockMoves, foldChange, foldKeys, groupSpaces, knownKey, mainItem, parseNote, projectLabel, promotions, registryEventMatches, reparentName, sortGroups, spaceTree, stripTitleTag, treeOrder, workstreamKey, workstreamName } from "./registry.js";
import { ackToken, agentStatus, effectiveStatus, markable, publishedGlance, screenGlance, sessionGlance, sessionPath } from "./glance.js";
import { freshProblems, githubRepo, linkedPulls, nudgeText, pullIcon, pullLabel, pullProblems, pullStage, pullWaiting, sshHost, stackFor, unfiledStale } from "./pulls.js";
import { matchingAgents, overridesFor, placedPulls, prunePullOverrides, pullKey } from "./pr-agent.js";
import { archiveRows, archiveScope, sharedArchiveName, unsettledAgents, archivedItemKey, archivedProjectKey, archivedWorkstreams, knownWorkstreams, markAgentsDone, pendingRenames, processDeleteRequests, projectOverrides, promotedProjects, reconcilePendingProjects, reconcilePrPlacements, reconcileTentative, registryPaths, rememberProject, rememberWorkstreams, renameWorkstream, showWorkstreamOverlay, taskRoots, menuHeight, WorkstreamDialog } from "./interactions.js";
import { drainTerminalMoves, terminalSource } from "./movement.js";
import { toggleSidebar } from "./sidebar.js";
import { jiraStatus, openspecCandidates, openspecPath, specProgress, ticketsFor } from "./tickets.js";

const REGISTRY_INTERVAL = 60000;
const GIT_INTERVAL = 60000;
const PR_INTERVAL = 90000;
const SEARCH_INTERVAL = 300000;
const OPEN_LIMIT = 40;
const GLANCE_INTERVAL = 30000;
const TICKET_INTERVAL = 300000;
const SPEC_INTERVAL = 60000;
const NUDGE_RETRY = 60000;
const NUDGES_PER_HOUR = 3;
const SNAPSHOT_INTERVAL = 2000;
const OPEN_FIELDS = "number,title,state,isDraft,headRefName,baseRefName,reviewDecision,statusCheckRollup,url,mergedAt,closedAt";
const MERGED_FIELDS = "number,title,state,headRefName,baseRefName,url,mergedAt,closedAt";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// Herdr's strong space colors in mods/sheet-side/spaces.js.
const STRONG = { ansi6: "#1b8a7e", ansi3: "#c8653a", ansi4: "#3f74d9", ansi5: "#7461e0", ansi2: "#2f8f55", ansi1: "#c24f84" };
// Herdr's spaces list gives each new space a color; this sidebar replaces it, so a space with
// no stored color gets one picked from its id, the same one every time.
const spaceColor = id => shared("space.colors")?.[id]
  ?? Object.keys(STRONG)[[...id].reduce((sum, char) => (sum * 31 + char.codePointAt(0)) % 997, 0) % 6];
// Herdr's "blocked" means the agent is waiting on the person; say so.
const statusWord = state => state === "urgent" ? "needs you now" : state === "blocked" ? "needs you" : state;
// Urgent has no theme color of its own: it borrows the theme's red.
const stateColor = (t, state) => state === "urgent" ? t.ansi1 ?? t.blocked ?? t.dim : state === "checked" ? t.ansi6 ?? t.muted ?? t.dim : t[state] ?? t.dim;
const stronger = (a, b) => (STATUS_RANK[a] ?? 0) >= (STATUS_RANK[b] ?? 0) ? a : b;
const settled = status => status === "done" || status === "idle";
const STATUS_FILTERS = [["blocked", "Needs you"], ["checked", "Checked"], ["done", "Done"], ["working", "Working"], ["idle", "Idle"]];
const filterStatus = status => status === "urgent" ? "blocked" : status;
const statusSelection = value => Array.isArray(value) ? STATUS_FILTERS.map(([key]) => key).filter(key => value.includes(key)) : [];
const machineSelection = value => Array.isArray(value) ? [...new Set(value.filter(machine => machine === null || typeof machine === "string"))] : [];
const expandHome = path => path === "~" ? home() : path.startsWith("~/") ? home() + path.slice(1) : path;
// Tokens stay in the subprocess environment, not in arguments or files.
const FETCH_LOGIN = String.raw`
set +x
unset GH_DEBUG GITHUB_TOKEN
export GH_NO_UPDATE_NOTIFIER=1 GH_PROMPT_DISABLED=1
if [ -n "$1" ]; then
  unset GH_TOKEN
  GH_TOKEN="$(gh auth token --user "$1")" || exit $?
  export GH_TOKEN
fi
gh api user -q .login
`;
const FETCH_PULLS = String.raw`
set +x
unset GH_DEBUG GITHUB_TOKEN
export GH_NO_UPDATE_NOTIFIER=1 GH_PROMPT_DISABLED=1
user=$1 repo=$2 open_fields=$3 merged_fields=$4
tempdir=$TMPDIR
[ -n "$tempdir" ] || tempdir=/tmp
errfile=$(mktemp "$tempdir/workstreams-gh.XXXXXX") || exit $?
trap 'rm -f "$errfile"' EXIT
if [ -n "$user" ]; then
  unset GH_TOKEN
  GH_TOKEN="$(gh auth token --user "$user" 2>"$errfile")" || { code=$?; cat "$errfile" >&2; exit "$code"; }
  export GH_TOKEN
fi
query() {
  result=$(gh pr list -R "$repo" --author @me --state "$1" --limit "$2" --json "$3" 2>"$errfile")
  code=$?
  if [ "$code" -ne 0 ] && grep -Eq '(HTTP |status code )5[0-9][0-9]' "$errfile"; then
    result=$(gh pr list -R "$repo" --author @me --state "$1" --limit "$2" --json "$3" 2>"$errfile")
    code=$?
  fi
  if [ "$code" -ne 0 ]; then cat "$errfile" >&2; return "$code"; fi
  printf '%s' "$result"
}
failed=0
open=$(query open ${OPEN_LIMIT} "$open_fields") || { open=null; failed=1; }
merged=$(query merged 30 "$merged_fields") || { merged=null; failed=1; }
threads=$(gh api graphql -f 'query=query($q:String!){search(query:$q,type:ISSUE,first:40){nodes{... on PullRequest{number reviewThreads(first:100){nodes{isResolved comments(last:1){nodes{author{login}}}}}}}}}' -f "q=repo:$repo is:pr is:open author:@me" 2>"$errfile") || { cat "$errfile" >&2; threads=null; failed=1; }
printf '[%s,%s,%s]\n' "$open" "$merged" "$threads"
exit "$failed"
`;
const FETCH_PULL_BATCH = String.raw`
set +x
unset GH_DEBUG GITHUB_TOKEN
export GH_NO_UPDATE_NOTIFIER=1 GH_PROMPT_DISABLED=1
if [ -n "$1" ]; then
  unset GH_TOKEN
  GH_TOKEN="$(gh auth token --user "$1")" || exit $?
  export GH_TOKEN
fi
gh api graphql -f "query=$4" -f "owner=$2" -f "repo=$3"
`;
const FETCH_PULL_SEARCH = String.raw`
set +x
unset GH_DEBUG GITHUB_TOKEN
export GH_NO_UPDATE_NOTIFIER=1 GH_PROMPT_DISABLED=1
if [ -n "$1" ]; then
  unset GH_TOKEN
  GH_TOKEN="$(gh auth token --user "$1")" || exit $?
  export GH_TOKEN
fi
gh api graphql -f "query=$2"
`;
const SEARCH_PULL_QUERY = `query {
  viewer { login }
  search(type: ISSUE, query: "is:pr is:open author:@me archived:false", first: 100) {
    nodes {
      ... on PullRequest {
        repository { nameWithOwner }
        number title url state isDraft updatedAt headRefName baseRefName reviewDecision
        reviewThreads(first:100) { nodes { isResolved comments(last:1) { nodes { author { login } } } } }
        commits(last:1) {
          nodes { commit { statusCheckRollup { contexts(first:100) {
            nodes { ... on CheckRun { name conclusion status } ... on StatusContext { context state } }
          } } } }
        }
      }
    }
  }
}`;
const UNFILED_FOLD = "\u0000unfiled";
const DEFAULT_GH_ACCOUNTS = { ddoghq: "saje-liese_ddog", DataDog: "saje-liese_ddog", LieseOnLife: "LieseOnLife" };
const keyFor = (machine, cwd) => JSON.stringify([machine ?? null, cwd]);
const repoKey = repo => repo.toLowerCase();
const canFetchMissing = data => Boolean(data && !data.listFailed && !(data.listFailed === undefined && data.error));
const workstreamTarget = item => item.space ?? { name: item.name, group: item.group, machine: item.machine, ...(item.offline ? { offline: true } : {}), withoutSpace: true };
const rowId = item => item.space?.id ?? workstreamKey(item);
const targetKey = space => space.withoutSpace ? workstreamKey({ space: null, name: space.name, group: space.group, machine: space.machine }) : `space:${space.id}`;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}



export default class Workstreams extends View {
  init(_props, cx) {
    if (props()?.dialog) { this.dialog = new WorkstreamDialog(props(), cx); return; }
    this.dragHandle = cx.focus_handle();
    this.searchInput = InputState.new({ placeholder: "Search workstreams…" });
    this.searchInput.on("change", (_event, cx) => cx.notify());
    this.drag = null;
    this.hoveredDrop = null;
    this.notes = [];
    this.places = {};
    this.paneBranches = new Map();
    this.placeVersions = new Map();
    this.repos = {};
    this.movedPulls = {};
    this.pullBatches = new Map();
    this.searchPulls = new Map();
    this.ghLogins = new Map();
    this.sshHosts = new Map();
    this.glances = {};
    this.tickets = {};
    this.specs = {};
    this.nudging = new Set();
    this.nudgeTried = new Map();
    this.urgentSeen = new Map();
    this.snapshot = null;
    this.snapshotText = undefined;
    this.snapshotBusy = false;
    this.snapshotAt = 0;
    this.jobs = [];
    this.pending = new Set();
    this.workers = 0;
    this.watchers = new Map();
    this.registryDue = 0;
    this.registryBusy = false;
    this.registryReady = false;
    this.promoting = new Map();
    this.width = null;
    this.registryRevision = shared("workstreams.registryRevision");
    this.deleteBusy = false;
    this.deletePending = false;
    this.deleteWaiting = false;
    this.deleteAt = 0;
    this.badge = null;
    this.wasVisible = Boolean(window()?.visible);
    this.ghAccounts = new Map(Object.entries(DEFAULT_GH_ACCOUNTS).map(([owner, user]) => [owner.toLowerCase(), user]));
    const accounts = props()?.gh_accounts;
    if (accounts && typeof accounts === "object" && !Array.isArray(accounts)) {
      for (const [owner, user] of Object.entries(accounts)) this.ghAccounts.set(owner.toLowerCase(), typeof user === "string" ? user : "");
    }
    const configured = props()?.registryDirs;
    this.dirs = (Array.isArray(configured) ? configured : [`${home()}/Obsidian/Tech-2`])
      .filter(path => typeof path === "string" && path.length).map(expandHome);
    this.vaultRoot = expandHome(typeof props()?.vaultRoot === "string" ? props().vaultRoot : `${home()}/Obsidian/Tech-2`);
    this.vaultName = typeof props()?.vaultName === "string" ? props().vaultName : "Tech-2";
    const roots = props()?.repoRoots;
    this.repoRoots = (Array.isArray(roots) ? roots : ["~/dd", "~/repos", "~/go/src/github.com/DataDog", "~"])
      .filter(path => typeof path === "string" && path.length).map(expandHome);
    this.nudgeAgents = props()?.nudgeAgents !== false;
    this.stateFile = expandHome(typeof props()?.stateFile === "string" ? props().stateFile : `${appHome()}/workstreams-state.json`);
    if (checking()) return;
    this.scanRegistry(cx);
    for (const dir of this.dirs) this.watch(dir, cx);
    this.startTerminalMoves(cx);
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === "delete") { this.startDeleteRequests(cx); continue; }
        if (command === "execute-terminal-move") { this.startTerminalMoves(cx); continue; }
        if (command === "mark-done") { const targets = shared("workstreams.markDone"); setShared("workstreams.markDone", []); if (Array.isArray(targets)) markAgentsDone(targets); continue; }
        if (["new", "rename", "link", "move-terminal"].includes(command)) this.command(command);
        else if (command === "next" || command === "prev") this.stepSpace(command === "next" ? 1 : -1);
      }
    });
    cx.timer.every(500, cx => {
      const visible = Boolean(window()?.visible);
      if (this.drag && !window()?.active) this.cancelDrag(cx);
      if (visible && !this.wasVisible) cx.notify();
      this.wasVisible = visible;
      this.pump(cx);
      if (Date.now() - this.deleteAt >= 2000) this.startDeleteRequests(cx);
      this.flushSnapshot(cx);
      this.flushPrEvents();
      this.pruneArchivedTasks();
      for (const request of this.promoting.values()) if (request.expires <= Date.now()) { cx.notify(); break; }
      if (visible && this.registryDue && Date.now() >= this.registryDue) this.scanRegistry(cx);
    });
    cx.timer.every(REGISTRY_INTERVAL, cx => {
      if (window()?.visible) this.scanRegistry(cx);
    });
    cx.timer.every(GLANCE_INTERVAL, cx => { if (window()?.visible) cx.notify(); });
  }

  startTerminalMoves(cx) {
    const queue = shared("workstreams.terminalMoves");
    if (this.drainingMoves || !Array.isArray(queue) || !queue.length) return;
    this.drainingMoves = true;
    cx.spawn(async cx => {
      try { await drainTerminalMoves(cx); }
      finally {
        this.drainingMoves = false;
        this.startTerminalMoves(cx);
      }
    });
  }

  watch(dir, cx) {
    cx.spawn(async cx => {
      try {
        for (;;) {
          const pending = watchFolder(dir);
          this.watchers.set(dir, pending);
          const changed = await pending;
          if (this.watchers.get(dir) !== pending) return;
          this.watchers.delete(dir);
          if (!changed.length) return;
          if (changed.some(path => registryEventMatches(dir, path))) this.registryDue = Date.now() + 500;
        }
      } catch {
        // The periodic scan still covers missing folders and unavailable watches.
        this.watchers.delete(dir);
      }
    });
  }

  async close() {
    if (this.dialog) { this.dialog.dispose(); return; }
    this.searchInput?.release();
    for (const pending of this.watchers.values()) pending.cancel();
    this.watchers.clear();
  }

  reconcileRegistry(ss = null, overrides = projectOverrides()) {
    const provisional = Object.entries(knownWorkstreams()).filter(([, record]) => record.tentative);
    if (!provisional.length) return;
    if (!ss) {
      const unavailable = new Set(machines().filter(machine => machine.layout === "unavailable").map(machine => machine.name ?? null));
      const deleting = new Set(shared("workstreams.deleting") ?? []);
      ss = spaces().filter(space => !deleting.has(space.id) && !unavailable.has(space.machine ?? null));
    }
    const listed = new Set(ss.map(space => knownKey(space.machine, space.name)));
    const missing = provisional.filter(([key]) => !listed.has(key)).map(([key, record]) => ({ id: `provisional:${key}`, name: record.name, machine: record.machine, tabs: [] }));
    reconcileTentative(groupSpaces([...ss, ...missing], this.notes, overrides, promotedProjects(), {}, taskRoots()));
  }

  scanRegistry(cx) {
    if (!this.dirs.length) {
      this.notes = []; this.registryDue = 0; this.reconcileRegistry(); this.registryReady = true; cx.notify();
      if (this.deleteWaiting) { this.deleteWaiting = false; this.startDeleteRequests(cx); }
      return;
    }
    if (this.registryBusy) { this.registryDue = Date.now() + 500; return; }
    this.registryBusy = true;
    this.registryReady = false;
    this.registryDue = 0;
    cx.spawn(async cx => {
      try {
        const unique = await registryPaths(this.dirs), notes = [];
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(6, unique.length) }, async () => {
          while (next < unique.length) {
            const path = unique[next++];
            const text = await readTextFile(path);
            if (text === null) throw new Error(`Note disappeared: ${path}`);
            const note = parseNote(path, text, true);
            if (note) notes.push({ path, note });
          }
        }));
        notes.sort((a, b) => a.path.localeCompare(b.path));
        const nextNotes = notes.map(entry => entry.note);
        if (JSON.stringify(nextNotes) !== JSON.stringify(this.notes)) {
          this.notes = nextNotes;
          cx.notify();
        }
        this.reconcileRegistry();
        this.registryReady = true;
        cx.notify();
      } catch {
        // Keep the last good registry if the scanner cannot start or times out.
      }
      this.registryBusy = false;
      if (this.registryReady && this.deleteWaiting) { this.deleteWaiting = false; this.startDeleteRequests(cx); }
    });
  }

  promote(groups, all, cx) {
    const now = Date.now();
    for (const [id, request] of this.promoting) {
      if (!all.some(space => space.id === id && space.name === request.original) || request.expires <= now) this.promoting.delete(id);
    }
    if (!this.registryReady || this.registryBusy || shared("workstreams.dialog")) return;
    const saved = shared("workstreams.renaming"), pending = pendingRenames(all, now);
    if (saved && Object.keys(saved).length !== Object.keys(pending).length) setShared("workstreams.renaming", pending);
    const locked = new Set(Object.values(pending).flatMap(request => request.ids));
    const promoted = promotedProjects();
    let next = promoted;
    for (const group of groups) {
      const main = mainItem(group), key = projectLabel(group.name);
      if (main?.space && !Object.prototype.hasOwnProperty.call(next, key)) next = { ...next, [key]: main.space.id };
    }
    if (next !== promoted) setShared("workstreams.promoted", next);
    const candidates = promotions(groups);
    if (!candidates.length) return;
    const reserved = new Set(all.map(space => space.name));
    for (const change of candidates) {
      const group = groups.find(item => item.items.some(member => member.space.id === change.space.id));
      const failed = shared("workstreams.promotionFailures")?.[change.space.id];
      if (Object.prototype.hasOwnProperty.call(next, projectLabel(group.name)) || reserved.has(change.name)
          || (failed?.from === change.space.name && failed?.to === change.name)
          || group.items.some(item => this.promoting.has(item.space.id) || locked.has(item.space.id))) continue;
      reserved.add(change.name);
      const request = { original: change.space.name, expires: Infinity };
      this.promoting.set(change.space.id, request);
      cx.spawn(async cx => {
        const ready = () => { const layouts = machines(); return !checking() && !shared("workstreams.dialog") && layouts.length > 0 && layouts.every(machine => machine.layout === "ready"); };
        let completed = false;
        try {
          await renameWorkstream(change.space, change.name, this.dirs, ready, this.notes, null, false);
          rememberProject(group.name, change.space.id);
          completed = true;
        } catch (error) {
          if (ready()) {
            const failures = shared("workstreams.promotionFailures") ?? {};
            setShared("workstreams.promotionFailures", { ...failures, [change.space.id]: { from: change.space.name, to: change.name } });
            notify({ title: "Couldn't promote workstream", body: String(error?.message ?? error), level: "error" });
          }
        } finally {
          if (!completed && !ready()) this.promoting.delete(change.space.id);
          else request.expires = Date.now() + 60000;
          cx.notify();
        }
      });
    }
  }

  // A bounded shared queue keeps hundreds of panes from exhausting file descriptors.
  enqueue(id, work) {
    if (this.pending.has(id)) return;
    this.pending.add(id);
    this.jobs.push({ id, work });
  }

  pump(cx) {
    while (this.workers < 4 && this.jobs.length) {
      const job = this.jobs.shift();
      this.workers++;
      cx.spawn(async cx => {
        let changed = false;
        try { changed = await job.work(); } catch { /* Individual jobs keep their own error state. */ }
        this.pending.delete(job.id);
        this.workers--;
        if (changed) cx.notify();
        this.pump(cx);
      });
    }
  }

  async resolveHost(machine, alias) {
    const key = JSON.stringify([machine ?? null, alias]);
    if (!this.sshHosts.has(key)) {
      const pending = exec("ssh", ["-G", "--", alias], { on: machine, timeout: 5000 })
        .then(result => result.code === 0 ? result.stdout.match(/^hostname\s+(\S+)/m)?.[1] ?? null : null)
        .catch(() => null);
      this.sshHosts.set(key, pending);
      pending.then(host => { if (!host && this.sshHosts.get(key) === pending) this.sshHosts.delete(key); });
    }
    return await this.sshHosts.get(key);
  }

  requestPlace(machine, cwd) {
    const key = keyFor(machine, cwd), now = Date.now();
    if (now - (this.places[key]?.at ?? 0) < GIT_INTERVAL) return;
    const version = this.placeVersions.get(key) ?? 0;
    this.enqueue(`git:${key}`, async () => {
      const info = { at: Date.now(), repo: null, branch: null, root: null };
      try {
        const options = { cwd, on: machine, timeout: 15000 };
        const top = await exec("git", ["rev-parse", "--show-toplevel"], options);
        if (top.code === 0) {
          const root = top.stdout.replace(/\r?\n$/, "");
          info.root = root;
          const [branch, remote] = await Promise.all([
            exec("git", ["branch", "--show-current"], { ...options, cwd: root }),
            exec("git", ["remote", "get-url", "origin"], { ...options, cwd: root }),
          ]);
          info.branch = branch.code === 0 ? branch.stdout.trim() : null;
          if (remote.code === 0) {
            info.repo = githubRepo(remote.stdout);
            const alias = info.repo ? null : sshHost(remote.stdout);
            if (alias) {
              const host = await this.resolveHost(machine, alias);
              if (host) info.repo = githubRepo(remote.stdout, host);
            }
          }
        }
      } catch { /* An offline machine or a non-repo has no stack to display. */ }
      if ((this.placeVersions.get(key) ?? 0) !== version) return true;
      const previous = this.places[key];
      this.places[key] = info;
      return previous?.repo !== info.repo || previous?.branch !== info.branch || previous?.root !== info.root;
    });
  }

  async loginFor(account) {
    const key = account.toLowerCase();
    if (!this.ghLogins.has(key)) {
      const pending = exec("sh", ["-c", FETCH_LOGIN, "workstreams-login", account], { timeout: 30000 })
        .then(result => {
          const login = result.stdout.trim();
          if (result.code !== 0 || !login) throw new Error((result.stderr || "GitHub login unavailable").trim());
          return login.toLowerCase();
        });
      this.ghLogins.set(key, pending);
      pending.catch(() => { if (this.ghLogins.get(key) === pending) this.ghLogins.delete(key); });
    }
    return await this.ghLogins.get(key);
  }

  requestRepo(repo) {
    const key = repoKey(repo), now = Date.now();
    if (now - (this.repos[key]?.at ?? 0) < PR_INTERVAL) return;
    this.enqueue(`gh:${key}`, async () => {
      const previous = this.repos[key];
      const record = { at: Date.now(), repo, pulls: previous?.pulls ?? [], threads: previous?.threads ?? {}, error: null, listFailed: true };
      try {
        const account = this.ghAccounts.get(repo.split("/")[0].toLowerCase()) || "";
        let login = null;
        try { login = await this.loginFor(account); }
        catch (error) { record.error = String(error.message ?? error).slice(0, 300); }
        const result = await exec("sh", ["-c", FETCH_PULLS, "workstreams-gh", account, repo, OPEN_FIELDS, MERGED_FIELDS], { timeout: 60000 });
        if (result.code !== 0) record.error = (result.stderr || `gh exited ${result.code}`).trim().slice(0, 300);
        if (result.stdout.trim()) {
          const [open, merged, response] = JSON.parse(result.stdout);
          if (Array.isArray(open) && Array.isArray(merged)) { record.pulls = [...open, ...merged]; record.listFailed = false; }
          const nodes = response?.data?.search?.nodes;
          if (login && !response?.errors?.length && Array.isArray(nodes)) {
            const threads = { ...record.threads };
            for (const pr of nodes) {
              if (!Number.isInteger(pr?.number) || !Array.isArray(pr.reviewThreads?.nodes)) continue;
              threads[pr.number] = pr.reviewThreads.nodes.filter(thread => {
                const last = thread.comments?.nodes?.[0];
                return !thread.isResolved && last && last.author?.login?.toLowerCase() !== login;
              }).length;
            }
            record.threads = threads;
          } else if (login && result.code === 0) record.error = "GitHub review threads unavailable";
        }
      } catch (error) { record.error = String(error.message ?? error).slice(0, 300); }
      if (record.listFailed && !record.error) record.error = "GitHub PRs unavailable";
      this.repos[key] = record;
      return previous?.error !== record.error || previous?.listFailed !== record.listFailed || JSON.stringify(previous?.pulls ?? []) !== JSON.stringify(record.pulls)
        || JSON.stringify(previous?.threads ?? {}) !== JSON.stringify(record.threads);
    });
  }

  requestSearchPulls(account) {
    const records = this.searchPulls ??= new Map(), key = account.toLowerCase(), previous = records.get(key);
    if (previous && Date.now() - previous.at < SEARCH_INTERVAL) return;
    this.enqueue(`search:${key}`, async () => {
      const previous = records.get(key);
      const record = { at: Date.now(), pulls: previous?.pulls ?? [], error: null };
      try {
        const result = await exec("sh", ["-c", FETCH_PULL_SEARCH, "workstreams-search", account, SEARCH_PULL_QUERY], { timeout: 60000 });
        if (result.code !== 0) throw new Error(result.stderr || `gh exited ${result.code}`);
        const body = JSON.parse(result.stdout), login = body?.data?.viewer?.login?.toLowerCase(), nodes = body?.data?.search?.nodes;
        if (body.errors?.length) throw new Error(body.errors[0].message || "GitHub search unavailable");
        if (!login || !Array.isArray(nodes)) throw new Error("GitHub search unavailable");
        record.pulls = nodes.map(raw => {
          const { repository, reviewThreads, commits, ...pr } = raw;
          if (!repository?.nameWithOwner || !Number.isSafeInteger(pr.number) || !Array.isArray(reviewThreads?.nodes))
            throw new Error("GitHub search returned incomplete pull requests");
          pr.statusCheckRollup = commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? [];
          const threads = reviewThreads.nodes.filter(thread => {
            const last = thread.comments?.nodes?.[0];
            return !thread.isResolved && last && last.author?.login?.toLowerCase() !== login;
          }).length;
          return { repo: repository.nameWithOwner, pr, threads };
        });
      } catch (error) { record.error = String(error?.message ?? error).trim().slice(0, 300); }
      records.set(key, record);
      return previous?.error !== record.error || JSON.stringify(previous?.pulls ?? []) !== JSON.stringify(record.pulls);
    });
  }

  searchedRepos() {
    const repos = new Map();
    for (const record of (this.searchPulls ?? new Map()).values()) for (const entry of record.pulls) {
      const key = repoKey(entry.repo);
      if (!repos.has(key)) repos.set(key, { repo: entry.repo, pulls: new Map(), threads: {} });
      const group = repos.get(key);
      if (!group.pulls.has(entry.pr.number)) {
        group.pulls.set(entry.pr.number, entry.pr);
        group.threads[entry.pr.number] = entry.threads;
      }
    }
    return repos;
  }

  requestMovedPulls(repo, numbers, visible) {
    const key = repoKey(repo), now = Date.now();
    const batches = this.pullBatches ??= new Map();
    let pending = batches.get(key);
    for (const number of numbers) {
      if (!Number.isSafeInteger(number) || number <= 0) continue;
      const cached = this.movedPulls[pullKey(repo, number)];
      if (cached?.pr?.state === "MERGED" || cached?.pr?.state === "CLOSED" || cached?.pr?.mergedAt) { pending?.delete(number); continue; }
      if (cached && (!visible || now - cached.at < PR_INTERVAL)) continue;
      if (!pending) { pending = new Set(); batches.set(key, pending); }
      pending.add(number);
    }
    if (!pending?.size) return;
    this.enqueue(`moved:${key}`, async () => {
      const queued = [...pending];
      pending.clear();
      const data = this.repos[key];
      if (!canFetchMissing(data)) return false;
      const listed = new Set(data.pulls.map(pr => pr.number));
      const selected = queued.filter(number => {
        const cached = this.movedPulls[pullKey(repo, number)];
        return !listed.has(number) && cached?.pr?.state !== "MERGED" && cached?.pr?.state !== "CLOSED"
          && !cached?.pr?.mergedAt && (!cached || Date.now() - cached.at >= PR_INTERVAL);
      });
      if (!selected.length) return pending.size > 0;
      const fields = "number title state isDraft headRefName baseRefName reviewDecision url mergedAt closedAt reviewThreads(first:100){nodes{isResolved comments(last:1){nodes{author{login}}}}} commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){nodes{... on CheckRun{conclusion status} ... on StatusContext{state}}}}}}}";
      const aliases = selected.map(number => `p${number}:pullRequest(number:${number}){${fields}}`).join(" ");
      const query = `query($owner:String!,$repo:String!){viewer{login} repository(owner:$owner,name:$repo){${aliases}}}`;
      let body = null, failure = null;
      try {
        const [owner, name] = repo.split("/");
        const account = this.ghAccounts.get(owner.toLowerCase()) || "";
        const result = await exec("sh", ["-c", FETCH_PULL_BATCH, "workstreams-prs", account, owner, name, query], { timeout: 30000 });
        if (result.stdout.trim()) body = JSON.parse(result.stdout);
        if (result.code !== 0 && !body?.errors?.length) failure = result.stderr || `gh exited ${result.code}`;
        if (!body?.data?.repository && !body?.errors?.length && !failure) failure = "GitHub pull requests unavailable";
      } catch (error) { failure = String(error.message ?? error); }
      const errors = body?.errors ?? [];
      const globalError = errors.find(error => !Array.isArray(error.path) || (error.path[0] !== "viewer"
        && (error.path[0] !== "repository" || !/^p\d+$/.test(error.path[1] ?? ""))));
      const login = body?.data?.viewer?.login?.toLowerCase();
      let changed = false;
      for (const number of selected) {
        const pull = pullKey(repo, number), previous = this.movedPulls[pull], alias = `p${number}`;
        const record = { at: Date.now(), pr: previous?.pr ?? null, threads: previous?.threads, error: null };
        const aliasErrors = errors.filter(error => error.path?.[0] === "repository" && error.path?.[1] === alias);
        const raw = body?.data?.repository?.[alias];
        if (raw) {
          const { reviewThreads, commits, ...pr } = raw;
          pr.statusCheckRollup = aliasErrors.some(error => error.path?.includes("commits"))
            ? previous?.pr?.statusCheckRollup ?? [] : commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? [];
          record.pr = pr;
          if (pr.state === "OPEN" && login && Array.isArray(reviewThreads?.nodes)) {
            record.threads = reviewThreads.nodes.filter(thread => {
              const last = thread.comments?.nodes?.[0];
              return !thread.isResolved && last && last.author?.login?.toLowerCase() !== login;
            }).length;
          } else if (pr.state === "OPEN" && !aliasErrors.length && !failure && !globalError) {
            record.error = "GitHub review threads unavailable";
          }
        }
        const message = aliasErrors[0]?.message || globalError?.message || failure || (!raw ? "GitHub pull request unavailable" : null);
        if (message) record.error = String(message).trim().slice(0, 300);
        this.movedPulls[pull] = record;
        if (JSON.stringify(previous?.pr ?? null) !== JSON.stringify(record.pr) || previous?.threads !== record.threads || previous?.error !== record.error) changed = true;
      }
      return changed || pending.size > 0;
    });
  }

  requestGlance(agent, terminal, machine) {
    if (publishedGlance(terminal) !== null) {
      delete this.glances[agent.address];
      return;
    }
    const path = sessionPath(terminal);
    let state = this.glances[agent.address];
    if (!state || state.status !== agent.status || state.path !== path)
      state = this.glances[agent.address] = { status: agent.status, path, at: 0, line: "" };
    if (Date.now() - state.at < GLANCE_INTERVAL) return;
    this.enqueue(`read:${agent.address}`, async () => {
      const current = terminals().find(item => item.address === agent.address);
      if (publishedGlance(current) !== null) return false;
      let line = "";
      try {
        const result = path ? await exec("tail", ["-n", "200", path], { on: machine, timeout: 10000 })
          : await hc(["read", "--lines", "0", agent.address]);
        if (result.code === 0) line = path ? sessionGlance(result.stdout) : screenGlance(result.stdout);
      } catch { /* An unavailable terminal or session just has no glance. */ }
      if (this.glances[agent.address] !== state) return true;
      const changed = state.line !== line;
      state.at = Date.now();
      state.line = line;
      return changed;
    });
  }

  requestTicket(key) {
    this.tickets ??= {};
    if (Date.now() - (this.tickets[key]?.at ?? 0) < TICKET_INTERVAL) return;
    this.enqueue(`jira:${key}`, async () => {
      const previous = this.tickets[key];
      const record = { at: Date.now(), status: previous?.status ?? null, error: null };
      try {
        const result = await exec("acli", ["jira", "workitem", "view", key, "--fields", "status", "--json"], { timeout: 30000 });
        if (result.code === 0) record.status = jiraStatus(result.stdout);
        else record.error = (result.stderr || result.stdout || `acli exited ${result.code}`).trim().slice(0, 300);
      } catch (error) { record.error = String(error?.message ?? error).slice(0, 300); }
      this.tickets[key] = record;
      return previous?.status !== record.status || previous?.error !== record.error;
    });
  }

  requestSpec(value) {
    this.specs ??= {};
    if (Date.now() - (this.specs[value]?.at ?? 0) < SPEC_INTERVAL) return;
    this.enqueue(`spec:${value}`, async () => {
      const previous = this.specs[value];
      const record = { at: Date.now(), path: null, done: 0, total: 0 };
      for (const folder of openspecCandidates(value, this.repoRoots ?? [], home())) {
        const text = await readTextFile(`${folder}/tasks.md`).catch(() => null);
        if (text === null) continue;
        Object.assign(record, { path: `${folder}/tasks.md` }, specProgress(text));
        break;
      }
      this.specs[value] = record;
      return previous?.path !== record.path || previous?.done !== record.done || previous?.total !== record.total;
    });
  }

  // Loose tasks are not remembered after their space closes; keep offline tasks until their machine returns.
  pruneArchivedTasks() {
    const archived = archivedWorkstreams(), tasks = Object.entries(archived).filter(([key, value]) => key.startsWith("space:") && value?.task);
    if (!tasks.length) return;
    const all = spaces(), live = new Set(all.map(space => space.id)), listed = new Set(all.map(space => space.machine ?? null));
    const remembered = new Set();
    for (const record of Object.values(knownWorkstreams())) {
      if (record?.spaceId) remembered.add(record.spaceId);
      if (record?.archiveId) remembered.add(record.archiveId);
    }
    const layouts = machines(), ready = new Set(layouts.filter(machine => machine.layout === "ready").map(machine => machine.name ?? null));
    if (!layouts.some(machine => machine.name == null)) ready.add(null);
    let next = archived;
    for (const [key, value] of tasks) if (!live.has(key.slice(6)) && !remembered.has(key.slice(6)) && ready.has(value.machine ?? null) && (value.machine == null || listed.has(value.machine))) {
      if (next === archived) next = { ...archived };
      delete next[key];
    }
    if (next !== archived) setShared("workstreams.archived", next);
  }

  // Observations are assembled during rendering, but persisted and announced by the timer.
  flushPrEvents() {
    const observations = this.prObservations;
    if (!observations?.size) return;
    this.prObservations = null;
    const saved = shared("workstreams.prEvents"), stored = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
    let next = stored;
    for (const [key, observation] of observations) {
      const previous = stored[key], current = { ...(previous ?? {}), ...observation.state }, events = [];
      if (previous) {
        const add = (type, text, detail = null) => events.push({ type, detail, notification: { title: `${observation.repo} #${observation.number}: ${text}`, body: observation.title ?? "", level: "info", action: observation.action } });
        if (current.threads != null && previous.threads != null && current.threads > previous.threads) add("threads", `${current.threads} review ${current.threads === 1 ? "thread" : "threads"} to answer`, current.threads);
        if (Array.isArray(observation.state.failing)) {
          const prior = new Set(previous.failing ?? []);
          const failing = previous.failing || previous.red === false ? current.failing.filter(name => !prior.has(name)) : [];
          if (failing.length) add("checks", "Checks failed", failing);
        }
        if (current.approved && previous.approved === false) add("approved", "Approved");
        if (current.merged && previous.merged === false) add("merged", "Merged");
      }
      if (JSON.stringify(current) !== JSON.stringify(previous)) {
        if (next === stored) next = { ...stored };
        next[key] = current;
      }
      if (this.nudging?.has(key) && events.length) {
        this.pendingPrEvents ??= new Map();
        this.pendingPrEvents.set(key, [...(this.pendingPrEvents.get(key) ?? []), ...events]);
      } else this.announcePrEvents(key, events);
    }
    if (next !== stored) setShared("workstreams.prEvents", next);
  }

  announcePrEvents(key, events) {
    const nudge = this.announcedNudges?.get(key);
    this.announcedNudges?.delete(key);
    for (const event of events) {
      if (event.type === "threads" && event.detail === nudge?.threads) continue;
      if (event.type === "checks" && event.detail.every(name => nudge?.failing.has(name))) continue;
      notify(event.notification);
    }
  }

  // Studio's owner wake: when an open PR of mine gets a newly failed check, more review threads to
  // answer, or a changes-requested review, tell the idle agent on its branch. Each problem once
  // (remembered in shared state, so restarts don't repeat it), at most NUDGES_PER_HOUR per PR.
  nudgeOwners(locations, orchestrators, all, cx) {
    const saved = shared("workstreams.nudges");
    const stored = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
    const now = Date.now();
    this.nudging ??= new Set();
    this.nudgeTried ??= new Map();
    let next = stored;
    const forget = key => { const { [key]: _, ...rest } = next; next = rest; };
    const loaded = new Map();
    for (const record of Object.values(this.repos ?? {})) {
      if (!record?.repo) continue;
      // Only a fetch that listed PRs can say one is gone; a failed one keeps the last pulls.
      if (!record.listFailed) loaded.set(record.repo.toLowerCase(), new Set((record.pulls ?? []).map(pr => pr.number)));
      // A PR that merged between the open and merged queries is in both lists; the merged one wins.
      for (const pr of new Map((record.pulls ?? []).map(pr => [pr.number, pr])).values()) {
        const key = pullKey(record.repo, pr.number), raw = stored[key];
        const previous = raw && Array.isArray(raw.failing) ? raw : null;
        const current = pullProblems(pr, record.threads?.[pr.number] ?? 0);
        if (!current) {
          // Keep this hour's sends, so a fix, push, fail loop stays under the cap.
          const recent = (Array.isArray(previous?.sent) ? previous.sent : []).filter(at => now - at < 3600000);
          if (!recent.length) { if (raw) forget(key); }
          else if (previous.failing.length || previous.threads || previous.changes || previous.sent.length !== recent.length)
            next = { ...next, [key]: { failing: [], threads: 0, changes: false, sent: recent } };
          continue;
        }
        const fresh = freshProblems(previous, current);
        if (!fresh.length) {
          // Fewer problems than last time: remember that, so one coming back is news again.
          if (previous && (previous.failing.join("\n") !== current.failing.join("\n") || previous.threads !== current.threads || previous.changes !== current.changes))
            next = { ...next, [key]: { ...current, sent: Array.isArray(previous.sent) ? previous.sent : [] } };
          continue;
        }
        const sent = (Array.isArray(previous?.sent) ? previous.sent : []).filter(at => now - at < 3600000);
        if (this.nudging.has(key) || sent.length >= NUDGES_PER_HOUR || now - (this.nudgeTried.get(key) ?? 0) < NUDGE_RETRY) continue;
        const agent = matchingAgents(pr, record.repo, locations, orchestrators, all, null, null)[0];
        // Never talk over a question to the person, or into a running turn.
        const status = agent && orchestrators.find(item => item.address === agent.address)?.status;
        if (status !== "done" && status !== "idle") continue;
        this.nudging.add(key);
        this.nudgeTried.set(key, now);
        const text = nudgeText(record.repo, pr, fresh);
        cx.spawn(async cx => {
          try {
            const result = await hc(["send", "--if", "idle", agent.address, text]);
            if (result.code !== 0) return;
            const latest = shared("workstreams.nudges");
            setShared("workstreams.nudges", { ...(latest && typeof latest === "object" && !Array.isArray(latest) ? latest : {}), [key]: { ...current, sent: [...sent, Date.now()] } });
            this.announcedNudges ??= new Map();
            const previousFailures = new Set(previous?.failing ?? []);
            this.announcedNudges.set(key, { threads: current.threads > (previous?.threads ?? 0) ? current.threads : null, failing: new Set(current.failing.filter(name => !previousFailures.has(name))) });
            notify({ title: `Told ${stripTitleTag(agent.label)} about #${pr.number}`, body: fresh.join("; "), level: "info", action: { name: "agent.focus", args: { terminal: agent.address } } });
          } catch { /* The core is unreachable: try again after NUDGE_RETRY. */ }
          finally {
            // A send can wait on a person's draft for a minute; back off from when it ended.
            this.nudgeTried.set(key, Date.now());
            this.nudging.delete(key);
            const pending = this.pendingPrEvents?.get(key);
            if (pending) { this.pendingPrEvents.delete(key); this.announcePrEvents(key, pending); }
            cx.notify();
          }
        });
      }
    }
    // PRs that fell out of the fetched lists won't change again.
    for (const key of Object.keys(next)) {
      const at = key.lastIndexOf("#");
      if (loaded.get(key.slice(0, at))?.has(Number(key.slice(at + 1))) === false) forget(key);
    }
    if (next !== stored) setShared("workstreams.nudges", next);
  }

  // Herdr toasts when an agent needs you or finishes; an urgent glance gets its own, once per line.
  announceUrgent(orchestrators, terminalByAddress) {
    const seen = this.urgentSeen ?? new Map(), current = new Map();
    for (const agent of orchestrators) {
      if (agent.status !== "urgent") continue;
      const terminal = terminalByAddress.get(agent.address);
      const line = String(terminal?.labels?.["workstreams.glance"] ?? "").trim();
      current.set(agent.address, line);
      if (seen.get(agent.address) !== line)
        notify({ title: `${this.agentLabel(agent, terminal)} needs you now`, body: line.slice(0, 300), level: "warning", action: { name: "agent.focus", args: { terminal: agent.address } } });
    }
    this.urgentSeen = current;
  }

  startDeleteRequests(cx) {
    if (this.deleteBusy) { this.deletePending = true; return; }
    this.deleteAt = Date.now();
    this.deleteBusy = true;
    cx.spawn(async cx => {
      try {
        const deferred = () => {
          this.deleteWaiting = true;
          if (this.registryReady) { this.deleteWaiting = false; this.startDeleteRequests(cx); }
        };
        if (await processDeleteRequests(`${appHome()}/data/workstreams/requests`, () => this.notes, Date.now(), this.dirs, () => this.registryReady, deferred)) cx.notify();
      }
      catch (error) { notify({ title: "Workstream delete failed", body: String(error?.message ?? error), level: "error" }); }
      finally {
        this.deleteBusy = false;
        if (this.deletePending) { this.deletePending = false; this.startDeleteRequests(cx); }
      }
    });
  }

  // What the sidebar shows, as JSON for agents (bin/workstreams.mjs). Written only when it changes,
  // at most every SNAPSHOT_INTERVAL.
  flushSnapshot(cx) {
    const text = this.snapshot;
    if (!text || this.snapshotBusy || text === this.snapshotText || Date.now() - this.snapshotAt < SNAPSHOT_INTERVAL) return;
    this.snapshotBusy = true;
    this.snapshotAt = Date.now();
    cx.spawn(async () => {
      try {
        const expected = this.snapshotText === undefined ? await readTextFile(this.stateFile) : this.snapshotText;
        if (expected !== text) await writeTextFile(this.stateFile, text, expected);
        this.snapshotText = text;
      } catch {
        // Another sidebar wrote it first: read it again next time.
        this.snapshotText = undefined;
      } finally { this.snapshotBusy = false; }
    });
  }

  chip(id, text, tooltip, target, t) {
    return div().id(id).px(5).py(2).rounded(5).flex_none().text_size(10.5).text_color(t.muted).bg(t.raised).tooltip(tooltip)
      .when(Boolean(target), el => el.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => { exec("open", ["--", target]).catch(() => {}); }))
      .child(text);
  }

  // Jira tickets and OpenSpec progress from the notes, as chips under a workstream's agents.
  ticketRows(notes, id, t, visible, draw, depth, sink) {
    const tickets = new Map(), specs = new Set();
    for (const note of notes) {
      if (!note) continue;
      for (const ticket of ticketsFor(note)) if (!tickets.has(ticket.key)) tickets.set(ticket.key, ticket);
      if (note.openspec && openspecPath(note.openspec)) specs.add(openspecPath(note.openspec));
    }
    if (!tickets.size && !specs.size) return [];
    const chips = [];
    for (const ticket of tickets.values()) {
      if (!checking() && (visible || !this.tickets?.[ticket.key])) this.requestTicket(ticket.key);
      const record = this.tickets?.[ticket.key], status = record?.status ?? null;
      sink.push({ kind: "jira", key: ticket.key, url: ticket.url, status });
      chips.push(this.chip(`ticket-${id}-${ticket.key}`, status ? `${ticket.key} · ${status}` : ticket.key,
        `${ticket.key}${status ? `: ${status}` : ""}${record?.error ? ` · Jira status unavailable: ${record.error}` : ""}`, ticket.url, t));
    }
    for (const spec of specs) {
      if (!checking() && (visible || !this.specs?.[spec])) this.requestSpec(spec);
      const record = this.specs?.[spec], name = spec.split("/").pop();
      const path = record?.path ?? null;
      sink.push({ kind: "openspec", name, path, done: path ? record.done : null, total: path ? record.total : null });
      chips.push(this.chip(`spec-${id}-${spec}`, path ? `📋 ${record.done}/${record.total}` : "📋 spec",
        path ? `OpenSpec ${name}: ${record.done} of ${record.total} tasks done` : `OpenSpec ${name}: no tasks.md found from ${spec}`, path, t));
    }
    return draw ? [h_flex().id(`tickets-${id}`).pl(28 + 12 * depth).pr(8).pb(4).gap(4).flex_wrap().flex_none().children(chips)] : [];
  }

  status(t, state) {
    return div().flex_none().text_size(11).text_color(state === "offline" ? t.muted : stateColor(t, state)).child(state === "offline" ? "offline" : state ? `● ${statusWord(state)}` : "");
  }

  machineTag(machine, t) {
    return div().min_w(0).max_w(80).flex_initial().flex_shrink(1).px(4).rounded(5).text_size(10).text_color(t.muted).bg(t.raised).truncate().tooltip(machine).child(machine);
  }

  openDialog(menu, details = {}) {
    this.cancelDrag();
    const popup = ["add", "project", "space", "pull", "terminal"].includes(menu);
    const menuSize = popup ? menuHeight(WorkstreamDialog.prototype.menuItems.call({ menu, p: details, project: details.project })) : 0;
    const groups = groupSpaces(spaces(), this.notes, projectOverrides(), promotedProjects(), knownWorkstreams(), taskRoots());
    const projects = groups.filter(group => !group.tasks).map(group => ({ name: group.name, note: group.projectNote }));
    for (const note of this.notes) if (note.type === "project-index" && !projects.some(project => projectLabel(project.name) === projectLabel(note.file)))
      projects.push({ name: note.file, note });
    for (const placement of Object.values(shared("workstreams.prs") ?? {})) {
      if (typeof placement?.project === "string" && !projects.some(project => projectLabel(project.name) === projectLabel(placement.project)))
        projects.push({ name: placement.project, note: this.notes.find(note => note.type === "project-index" && projectLabel(note.file) === projectLabel(placement.project)) ?? null });
    }
    projects.sort((a, b) => a.name.localeCompare(b.name));
    const workstreams = groups.flatMap(group => {
      const main = mainItem(group);
      return treeOrder(group, new Set()).map(({ item }) => item === main
        ? { space: workstreamTarget(item), group: group.name, main: true, label: group.name }
        : { space: workstreamTarget(item), group: group.name });
    });
    const currentProject = groups.find(group => (!details.space?.withoutSpace || !details.space.group || projectLabel(group.name) === projectLabel(details.space.group))
      && treeOrder(group, new Set()).some(entry => details.space?.withoutSpace ? !entry.item.space && entry.item.name === details.space.name : details.space?.id && entry.item.space?.id === details.space.id));
    showWorkstreamOverlay({ mod: "workstreams", kind: popup ? "popup" : "dialog", ...(popup ? { at: "pointer", width: 280, height: menuSize + 10 } : { width: 440, height: ["new", "rename"].includes(menu) ? 180 : 500 }),
      props: { dialog: true, menu, notes: this.notes, projects, workstreams, currentProject: currentProject && !currentProject.tasks ? currentProject.name : null, dirs: this.dirs, vaultRoot: this.vaultRoot, vaultName: this.vaultName, ...details } });
  }

  command(command) {
    if (command === "move-terminal") {
      const terminal = shared("workstreams.moveTerminal");
      setShared("workstreams.moveTerminal", null);
      if (typeof terminal === "string") this.openDialog("terminal-pick", { terminal });
      return;
    }
    const all = spaces(), current = all.find(space => space.id === focused()?.space) ?? all.find(space => space.active);
    const group = groupSpaces(all, this.notes, projectOverrides(), promotedProjects(), knownWorkstreams(), taskRoots()).find(group => group.items.some(item => item.space.id === current?.id));
    if (command === "new") this.openDialog("new");
    else if (current) {
      const item = group?.items.find(item => item.space.id === current.id);
      this.openDialog(command, { space: current, note: item?.note ?? null });
    }
  }

  stepSpace(delta) {
    const all = spaces(), current = all.find(space => space.id === focused()?.space) ?? all.find(space => space.active);
    const id = adjacentSpace(this.sidebarOrder ?? [], current?.id, delta);
    if (id) run("space.select", { id });
  }


  doneTargets(nodes) {
    const result = [];
    const visit = node => {
      for (const agent of this.agentsBySpace?.get(node.item.space?.id) ?? []) if (markable(agent.status)) result.push(agent.address);
      for (const child of node.children) visit(child);
    };
    for (const node of nodes) visit(node);
    return result;
  }

  terminalControls(element, address, label) {
    return element.when(this.drag?.moving && this.drag.terminal === address, el => el.opacity(0.5))
      .on_mouse_down("left", (event) => {
        this.suppressClick = false;
        this.hoveredDrop = null;
        this.drag = { terminal: address, label, start: event.position, offset: event.local_position ?? { x: 0, y: 0 }, bounds: event.bounds, moving: false, focus: focused() };
      }).on_mouse_down("right", (_event, cx) => {
        cx.stop_propagation();
        const agent = this.agentsByAddress?.get(address);
        this.openDialog("terminal", { terminal: address, doneTargets: agent && markable(agent.status) ? [address] : [], link: agent ? agentLink(label, address) : null });
      });
  }

  // Top-level rows (projects, with or without a main space, and tasks) reorder among themselves;
  // other rows reorder among spaces with the same parent on the same machine.
  siblings(target, drag = this.drag) {
    if (!drag || drag.terminal) return false;
    if (drag.top || target.top) return Boolean(drag.top && target.top && drag.key !== target.key && drag.top.machine === target.top.machine);
    if (!drag.space || !target.space || !target.entry || drag.key === target.key
        || (drag.space.machine ?? null) !== (target.space.machine ?? null)) return false;
    return drag.group === target.group && (drag.parent ? workstreamKey(drag.node.parent.item) : null) === (target.entry.parent ? workstreamKey(target.entry.parent.item) : null);
  }

  // A top-level row's spaces on its anchor's machine, in sidebar order: what moves when the row moves.
  // Each task is its own row, so a task moves alone.
  topBlock(group, space = null) {
    if (group.tasks) return space ? { machine: space.machine ?? null, anchor: space.id, ids: [space.id] } : null;
    const anchor = mainItem(group)?.space ?? group.items[0]?.space;
    if (!anchor) return null;
    const machine = anchor.machine ?? null;
    const ids = [];
    const visit = node => {
      if (node.item.space && (node.item.space.machine ?? null) === machine) ids.push(node.item.space.id);
      for (const child of node.children) visit(child);
    };
    for (const node of spaceTree(group)) visit(node);
    return { machine, anchor: anchor.id, ids };
  }

  validDrop(target) {
    const drag = this.drag;
    if (target.terminal && !drag?.terminal) return false;
    if (drag && !drag.space && !drag.terminal) return this.siblings(target);
    if (drag?.space) return Boolean(this.siblings(target) || (target.space && !this.containsNode(drag.node, targetKey(target.space))
      && reparentName(drag.space, target.space, drag.parent, drag.group, target.group)));
    if (!drag?.moving || !drag.terminal) return false;
    const all = spaces(), allPanes = panes();
    const source = terminalSource(drag.terminal, allPanes, all);
    if (target.terminal) {
      const destination = terminalSource(target.terminal, allPanes, all);
      return Boolean(source.pane && source.space && source.tab && destination.pane && destination.space && destination.tab && drag.terminal !== target.terminal
        && source.machine === destination.machine);
    }
    return !target.space || target.space.withoutSpace || (source.machine === (target.space.machine ?? null) && source.space?.id !== target.space.id);
  }

  containsNode(node, id) {
    return workstreamKey(node.item) === id || node.children.some(child => this.containsNode(child, id));
  }

  dropTarget(element, target) {
    const selected = this.drag?.moving && this.hoveredDrop?.key === target.key && this.validDrop(target);
    const place = selected ? this.hoveredDrop.place ?? "into" : null;
    const nests = () => {
      if (this.drag?.terminal) {
        if (!target.terminal) return true;
        const allPanes = panes(), all = spaces();
        return terminalSource(this.drag.terminal, allPanes, all).space?.id !== terminalSource(target.terminal, allPanes, all).space?.id;
      }
      return Boolean(this.drag?.space && target.space && !this.containsNode(this.drag.node, targetKey(target.space)) && reparentName(this.drag.space, target.space, this.drag.parent, this.drag.group, target.group));
    };
    const edgeAllowed = place => {
      if (!target.terminal || !target.tabPanes) return true;
      const allPanes = panes();
      const source = allPanes.find(pane => pane.terminal === this.drag.terminal);
      const destination = allPanes.find(pane => pane.terminal === target.terminal);
      if (!source || !destination) return false;
      const over = target.tabPanes.indexOf(destination.pane);
      if (over < 0) return false;
      if (source.tab !== destination.tab) return place === "before" ? over === 0 : over === target.tabPanes.length - 1;
      const from = target.tabPanes.indexOf(source.pane);
      return from >= 0 && over >= 0 && (place === "before" ? from === over + 1 : from + 1 === over);
    };
    const update = (event, cx) => {
      if (!this.drag?.moving) return;
      if (!this.validDrop(target)) {
        if (this.hoveredDrop) { this.hoveredDrop = null; cx.notify(); }
        return;
      }
      const fraction = event.local_position.y / event.bounds.height;
      const sibling = this.siblings(target) || Boolean(this.drag.terminal && target.terminal);
      let next = sibling && fraction < 0.3 ? "before" : sibling && fraction > 0.7 ? "after"
        : nests() ? "into" : target.terminal ? null : fraction < 0.5 ? "before" : "after";
      if ((next === "before" || next === "after") && !edgeAllowed(next)) next = null;
      if (!next) {
        if (this.hoveredDrop) { this.hoveredDrop = null; cx.notify(); }
        return;
      }
      if (this.hoveredDrop?.key !== target.key || this.hoveredDrop.place !== next) {
        this.hoveredDrop = { ...target, place: next };
        cx.notify();
      }
    };
    // "before" draws a line on this row's top edge; "after" lands below the row's whole block, so
    // render draws that line after the block (above whatever comes next).
    return element.relative().when(place === "into", el => el.bg(theme().selected))
      .when(place === "before", el => el.child(div().absolute().left(0).right(0).top(0).h(2).bg(theme().accent)))
      .on_mouse_move(update).on_hover((hovered, cx) => {
        if (hovered && this.drag?.moving && this.validDrop(target)) {
          if (this.hoveredDrop?.key !== target.key) this.hoveredDrop = nests() ? { ...target, place: "into" } : null;
        }
        else if (this.drag?.moving && this.hoveredDrop && (hovered || this.hoveredDrop.key === target.key)) this.hoveredDrop = null;
        if (this.drag?.moving) cx.notify();
      });
  }

  dragMove(event, cx) {
    if (!this.drag) return;
    if (event.pressed_button !== "left") { this.cancelDrag(cx); return; }
    if (!this.drag.moving && Math.hypot(event.position.x - this.drag.start.x, event.position.y - this.drag.start.y) >= 5) {
      this.drag.moving = true;
      this.suppressClick = true;
      this.dragHandle.focus();
    }
    if (this.drag.moving) {
      this.drag.position = event.local_position;
      cx.notify();
    }
  }

  cancelDrag(cx) {
    if (!this.drag) return;
    const previous = this.drag?.moving && this.drag.focus;
    this.drag = null;
    this.hoveredDrop = null;
    if (previous?.pane && panes().some(pane => pane.pane === previous.pane)) run("pane.focus", { pane: previous.pane });
    else if (previous && !previous.pane && previous.terminal && terminals().some(terminal => terminal.address === previous.terminal && terminal.state === "live")) run("pane.focus", { terminal: previous.terminal });
    cx?.notify();
  }

  drop(cx) {
    const drag = this.drag, target = this.hoveredDrop;
    this.cancelDrag(cx);
    if (!drag?.moving || !target) return;
    if (drag.top && target.top && (target.place === "before" || target.place === "after")) {
      if (!this.siblings(target, drag)) return;
      for (const move of blockMoves(spaces().map(space => space.id), drag.top.ids, target.top.ids, target.place, target.top.anchor)) run("space.move", move);
      return;
    }
    if (!drag.space && !drag.terminal) return;
    if (drag.space) {
      if (!target.space || this.containsNode(drag.node, targetKey(target.space))) return;
      if (target.place === "before" || target.place === "after") {
        if (!this.siblings(target, drag)) return;
        const members = (node, machine) => [node.item.space, ...node.children.flatMap(child => members(child, machine))].filter(space => space && (space.machine ?? null) === machine);
        const machine = drag.space.machine ?? null, block = members(drag.node, machine).map(space => space.id), targetBlock = members(target.entry, machine).map(space => space.id);
        const anchor = target.entry.item.space?.id ?? targetBlock[0];
        if (block.length === 1 && targetBlock.length === 1) {
          const all = spaces(), from = all.findIndex(space => space.id === block[0]), over = all.findIndex(space => space.id === anchor);
          if (from >= 0 && over >= 0) run("space.move", { id: block[0], index: over - Number(from < over) + Number(target.place === "after") + 1 });
        } else for (const move of blockMoves(spaces().map(space => space.id), block, targetBlock, target.place, anchor)) run("space.move", move);
        return;
      }
      const name = reparentName(drag.space, target.space, drag.parent, drag.group, target.group);
      if (!name) return;
      cx.spawn(async () => {
        try { await renameWorkstream(drag.space, name, this.dirs, undefined, this.notes, target.group); }
        catch (error) { notify({ title: "Couldn't move workstream", body: String(error?.message ?? error), level: "error" }); }
      });
      return;
    }
    const all = spaces(), allPanes = panes();
    const source = terminalSource(drag.terminal, allPanes, all);
    if (target.terminal) {
      const destination = terminalSource(target.terminal, allPanes, all);
      if (!source.pane || !source.space || !source.tab || !destination.pane || !destination.space || !destination.tab || drag.terminal === target.terminal || source.machine !== destination.machine) return;
      if (source.space.id === destination.space.id) {
        if (target.place !== "before" && target.place !== "after") return;
        if (source.tab.id === destination.tab.id) {
          const from = target.tabPanes?.indexOf(source.pane.pane) ?? -1, over = target.tabPanes?.indexOf(destination.pane.pane) ?? -1;
          if (from >= 0 && over >= 0 && (target.place === "before" ? from === over + 1 : from + 1 === over))
            run("pane.swap", { pane: source.pane.pane, target: destination.pane.pane });
          return;
        }
        const tabs = source.space.tabs, from = tabs.findIndex(tab => tab.id === source.tab.id), over = tabs.findIndex(tab => tab.id === destination.tab.id);
        const index = over - Number(from < over) + Number(target.place === "after") + 1;
        if (from >= 0 && over >= 0 && index !== from + 1) run("tab.move", { id: source.tab.id, index });
        return;
      }
      const position = target.place === "before" || target.place === "after" ? { tab: destination.tab.id, place: target.place } : null;
      this.openDialog("terminal-destination", { terminal: drag.terminal, destination: destination.space, position });
    } else if (target.space) {
      if (target.space.withoutSpace) {
        if (target.space.offline) return;
        this.openDialog("terminal-destination", { terminal: drag.terminal, destination: { ...target.space, machine: source.machine } });
      } else {
        const destination = all.find(space => space.id === target.space.id);
        if (!destination || source.machine !== (destination.machine ?? null) || source.space?.id === destination.id) return;
        this.openDialog("terminal-destination", { terminal: drag.terminal, destination });
      }
    } else this.openDialog("terminal-pick", { terminal: drag.terminal, filterGroup: target.group, project: target.project });
  }

  terminalClick(action) {
    if (this.suppressClick) { this.suppressClick = false; return; }
    action();
  }

  setFold(key, fold, defaultClosed = false) {
    const next = foldChange(foldKeys(shared("workstreams.collapsed")), foldKeys(shared("workstreams.expanded")), key, fold, defaultClosed);
    setShared("workstreams.collapsed", next.collapsed);
    setShared("workstreams.expanded", next.expanded);
  }

  chevron(key, folded, foldable, defaultClosed = false) {
    if (!foldable) return div().w(15).flex_none();
    return div().id(`fold-${key}`).w(15).flex_none().cursor_pointer()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.setFold(key, !folded, defaultClosed); })
      .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(15).flex_none());
  }

  projectRow(group, folded, t, rail = false, state = null) {
    const key = projectLabel(group.name), dragKey = `group:${group.name}`, top = this.topBlock(group);
    const row = h_flex().id(`project-name-${group.name}`).flex_none().items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
      .when(rail, el => el.w(48).h(28).gap(2).justify_center().text_size(11))
      .when(!rail, el => el.h(45).px(8).pt(4).gap(6).text_size(20).line_height("26px").font_black())
      .text_color(t.accent).tooltip(`${folded ? "Expand" : "Collapse"} ${group.name}`)
      .when(this.drag?.moving && this.drag.key === dragKey, el => el.opacity(0.5))
      .on_mouse_down("left", event => {
        this.suppressClick = false;
        if (!top) return;
        this.hoveredDrop = null;
        this.drag = { key: dragKey, top, group: group.name, label: group.name, depth: 0,
          start: event.position, offset: event.local_position ?? { x: 0, y: 0 }, bounds: event.bounds, moving: false, focus: focused() };
      })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); const archiveKey = archivedProjectKey(group.name); this.openDialog("project", { project: { name: group.name, note: group.projectNote }, archiveKey, archived: Boolean(archivedWorkstreams()[archiveKey]), doneTargets: this.doneTargets(spaceTree(group)) }); })
      .on_click(() => this.terminalClick(() => this.setFold(key, !folded)))
      .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(15).flex_none())
      .child(div().min_w(0).truncate().when(!rail, el => el.flex_1()).child(rail ? [...key][0] ?? "" : group.name))
      .when(Boolean(state), el => el.child(rail ? div().text_size(10).text_color(stateColor(t, state)).child("●") : this.status(t, state)));
    const target = this.dropTarget(row, { key: dragKey, group: group.name, top, project: { name: group.name, note: group.projectNote } });
    return rail ? h_flex().justify_center().flex_none().child(target) : target;
  }

  spaceControls(element, entry, group, project, label) {
    const space = workstreamTarget(entry.item), key = workstreamKey(entry.item);
    return element.when(this.drag?.moving && this.drag.key === key, el => el.opacity(0.5))
      .on_mouse_down("left", event => {
        this.suppressClick = false;
        this.hoveredDrop = null;
        this.drag = { key, space, node: entry, parent: entry.parent ? workstreamTarget(entry.parent.item) : null, depth: entry.depth, group: group.name, label,
          top: entry.depth === 0 ? this.topBlock(group, space) : null,
          start: event.position, offset: event.local_position ?? { x: 0, y: 0 }, bounds: event.bounds, moving: false, focus: focused() };
      }).on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.spaceMenu(entry, project, null, group.tasks, project ? spaceTree(group) : [entry], Boolean(project && entry.depth === 0));
      });
  }

  // A space's right-click menu; the PRs tab adds "Go to …" first, since its headers fold on click.
  spaceMenu(entry, project, goTo = null, isTask = false, doneNodes = [entry], projectHeader = false) {
    const space = workstreamTarget(entry.item);
    const itemKey = archivedItemKey(entry.item), archiveKey = entry.archiveKey ?? this.archiveItems?.get(entry.item) ?? (archivedWorkstreams()[itemKey] ? itemKey : projectHeader ? archivedProjectKey(project.name) : itemKey);
    this.openDialog("space", { space, note: entry.item.note, inheritedNote: entry.inheritedNote, hasChildren: entry.children.length > 0, project, projectHeader, isTask, archiveKey, archived: Boolean(archivedWorkstreams()[archiveKey]), parent: project ? null : space.name, parentGroup: project ? null : entry.item.group, archiveGroup: this.itemGroups?.get(entry.item) ?? entry.item.group ?? null, doneTargets: this.doneTargets(doneNodes), ...(goTo ? { goTo } : {}) });
  }

  // `foldable`: the row hides something when folded (child spaces, a second agent, shells, tickets).
  // Clicking a folded row's title opens it; leaving it changes nothing.
  spaceRow(entry, group, project, state, t, foldable = entry.children.length > 0, dimmed = false, machine = null, rail = false) {
    const { item, depth, closed } = entry, space = workstreamTarget(item);
    const top = depth === 0, key = top && !group.tasks ? projectLabel(group.name) : workstreamKey(item);
    const label = top ? (group.tasks ? space.name : group.name) : item.label;
    const emoji = EMOJI.exec(label)?.[0], letter = !emoji && layoutOptions().space_marks === "letter";
    const row = h_flex().id(`space-${rowId(item)}`).h(top ? 45 : 30).pl(top ? 8 : 8 + 12 * depth).pr(8).gap(6).flex_none().items_center().rounded(8).cursor_pointer()
      .when(top, el => el.pt(4).text_size(20).line_height("26px").font_black().text_color(t.accent))
      .when(!top, el => el.text_size(15).font_bold().text_color(t.ansi5 ?? t.accent))
      .when(dimmed, el => el.opacity(0.5))
      .when(space.active, el => el.bg(t.selected)).when(!space.active, el => el.hover(s => s.bg(t.hover)))
      .tooltip(`${space.name}${rail && machine ? ` · ${machine}` : ""}${item.moved ? " · moved" : ""}`)
      .on_click(() => this.terminalClick(() => {
        if (space.withoutSpace) this.setFold(key, !closed);
        else { if (closed && foldable) this.setFold(key, false); run("space.select", { id: space.id }); }
      }))
      .child(this.chevron(key, closed, foldable, entry.children.length === 0))
      .when(Boolean(emoji), el => el.child(h_flex().w(15).flex_none().items_center().justify_center().child(div().text_size(13).child(emoji))))
      .when(letter, el => {
        const color = spaceColor(space.id ?? workstreamKey(item));
        const fill = STRONG[color] ?? (/^#[0-9a-f]{6}$/i.test(color) ? color : t[color] ?? t.ansi6);
        return el.child(h_flex().size(18).flex_none().rounded(5).bg(fill).items_center().justify_center()
          .text_size(10.5).font_bold().text_color("#ffffff").child([...label][0]?.toUpperCase() ?? "?"));
      })
      .child(h_flex().flex_1().min_w(0).gap(4).items_center()
        .child(div().min_w(0).flex_initial().flex_shrink(10).truncate().child(emoji ? label.slice(emoji.length).trimStart() : label))
        .when(!rail && Boolean(machine), el => el.child(this.machineTag(machine, t))))
      .child(this.status(t, state));
    return this.dropTarget(this.spaceControls(row, entry, group, top && !group.tasks ? project : null, label),
      { key: workstreamKey(item), space, entry, group: group.tasks ? space.name : group.name, project, top: top ? this.topBlock(group, space) : null });
  }

  agentLabel(agent, terminal) {
    return stripTitleTag(terminal?.name || agent.pane_name || agent.title || agent.program?.name || agent.address);
  }

  // A space's only agent shows as a small line, without a status or glance row of its own.
  soloAgentRow(agent, terminal, t, depth = 0, tabPanes = null, machine = null) {
    const label = this.agentLabel(agent, terminal);
    const line = publishedGlance(terminal) ?? this.glances[agent.address]?.line;
    const row = this.terminalControls(h_flex().id(`agent-${agent.address}`).h(20).pl(29 + 12 * depth).pr(8).mb(2).gap(4).flex_none().items_center().rounded(6).cursor_pointer()
      .when(agent.focused, el => el.bg(t.selected)).when(!agent.focused, el => el.hover(s => s.bg(t.hover)))
      .tooltip(line || label)
      .on_click(() => this.terminalClick(() => run("agent.focus", { terminal: agent.address })))
      .child(div().min_w(0).flex_initial().flex_shrink(10).truncate().text_size(12).text_color(t.muted).child(label))
      .when(Boolean(machine), el => el.child(this.machineTag(machine, t))), agent.address, label);
    return this.dropTarget(row, { key: `terminal:${agent.address}`, terminal: agent.address, tabPanes });
  }

  agentRow(agent, terminal, t, depth = 0, tabPanes = null, machine = null) {
    const label = this.agentLabel(agent, terminal);
    const line = publishedGlance(terminal) ?? this.glances[agent.address]?.line;
    const row = this.terminalControls(v_flex().id(`agent-${agent.address}`).pl(28 + 12 * depth).pr(8).py(3).flex_none().rounded(8).cursor_pointer()
      .when(agent.focused, el => el.bg(t.selected)).when(!agent.focused, el => el.hover(s => s.bg(t.hover)))
      .on_click(() => this.terminalClick(() => run("agent.focus", { terminal: agent.address })))
      .child(h_flex().h(24).gap(6).items_center()
        .child(h_flex().flex_1().min_w(0).gap(4).items_center()
          .child(div().min_w(0).flex_initial().flex_shrink(10).truncate().tooltip(label).text_color(t.foreground).child(label))
          .when(Boolean(machine), el => el.child(this.machineTag(machine, t))))
        .child(this.status(t, agent.status)))
      .when(Boolean(line), el => el.child(div().pl(2).pb(2).min_w(0).truncate().text_size(11).text_color(t.dim).tooltip(line).child(line))), agent.address, label);
    return this.dropTarget(row, { key: `terminal:${agent.address}`, terminal: agent.address, tabPanes });
  }

  shellRow(pane, terminal, space, t, rail = false, depth = 0, tabPanes = null) {
    const label = pane.name || terminal?.name || pane.title || pane.terminal;
    const row = h_flex().id(`terminal-${pane.terminal}`).h(rail ? 25 : 30).pl(rail ? 0 : 28 + 12 * depth).pr(rail ? 0 : 8).gap(6).flex_none().items_center().rounded(8).cursor_pointer()
      .when(pane.focused, el => el.bg(t.selected)).when(!pane.focused, el => el.hover(s => s.bg(t.hover)))
      .tooltip(`${label}${rail && space.machine ? ` · ${space.machine}` : ""}`).on_click(() => this.terminalClick(() => {
        run("space.select", { id: space.id });
        run("tab.select", { id: pane.tab });
        run("pane.focus", { terminal: pane.terminal });
      }))
      .child(div().min_w(0).flex_initial().flex_shrink(10).truncate().text_color(t.foreground).child(label))
      .when(!rail && Boolean(space.machine), el => el.child(this.machineTag(space.machine, t)));
    const controlled = this.terminalControls(row, pane.terminal, label);
    return rail ? controlled : this.dropTarget(controlled, { key: `terminal:${pane.terminal}`, terminal: pane.terminal, tabPanes });
  }

  // Places a row's PRs (and counts the ones that need you); with `draw`, lists them for the PRs tab.
  pullRows(item, locations, t, visible, needsYou, draw, allLocations, orchestrators, all, project, overrides, depth = 0, sink = [], inbox = null) {
    const linked = linkedPulls(item?.note);
    const repos = new Map();
    if (inbox) repos.set(repoKey(inbox.repo), { repo: inbox.repo, branches: new Set(), links: [] });
    for (const location of locations) {
      if (!location.repo) continue;
      const key = repoKey(location.repo);
      if (!repos.has(key)) repos.set(key, { repo: location.repo, branches: new Set(), links: [] });
      if (location.branch) repos.get(key).branches.add(location.branch);
    }
    for (const link of linked) {
      const key = repoKey(link.repo);
      if (!repos.has(key)) repos.set(key, { repo: link.repo, branches: new Set(), links: [] });
      repos.get(key).links.push(link);
    }
    const targetSpace = item?.space?.id ?? (item?.name ? workstreamKey(item) : null);
    const targets = overridesFor(overrides, targetSpace, project?.name);
    for (const target of targets) {
      const key = repoKey(target.repo);
      if (!repos.has(key)) repos.set(key, { repo: target.repo, branches: new Set(), links: [] });
    }
    const rows = [];
    let error = null;
    for (const [key, info] of repos) {
      if (!inbox && !checking() && (visible || !this.repos[key])) this.requestRepo(info.repo);
      const data = inbox ? null : this.repos[key];
      const searched = inbox ?? this.searched?.get(key);
      const available = [...(data?.pulls ?? [])];
      const listed = new Set(available.map(pr => pr.number)), seen = new Set(listed);
      for (const [pull, cached] of Object.entries(inbox ? {} : this.movedPulls)) {
        if (pull.startsWith(`${key}#`) && cached.pr && !seen.has(cached.pr.number)) { available.push(cached.pr); seen.add(cached.pr.number); }
      }
      // Search results only fill gaps: the repo's own list and per-PR lookups are fresher. A complete
      // open list that leaves a searched PR out means it closed since the search ran.
      const complete = data && !data.listFailed && data.pulls.filter(pr => pr.state === "OPEN").length < OPEN_LIMIT;
      if (!complete) for (const pr of searched?.pulls.values() ?? []) if (!seen.has(pr.number)) { available.push(pr); seen.add(pr.number); }
      const missing = [];
      for (const target of [...info.links, ...targets.filter(target => repoKey(target.repo) === key)]) {
        const pull = pullKey(info.repo, target.number);
        if (!listed.has(target.number)) {
          missing.push(target.number);
          if (this.movedPulls[pull]?.error && !error) error = this.movedPulls[pull].error;
        }
      }
      if (!inbox && canFetchMissing(data) && !checking()) this.requestMovedPulls(info.repo, missing, visible);
      const pulls = inbox ? inbox.unfiled : placedPulls(item ? stackFor(available, info.branches, info.links) : [], available, info.repo, targetSpace, project?.name, overrides);
      const threads = { ...(complete ? null : searched?.threads), ...data?.threads };
      for (const pr of pulls) {
        const cachedThreads = this.movedPulls[pullKey(info.repo, pr.number)]?.threads;
        const count = listed.has(pr.number) ? threads[pr.number] ?? cachedThreads ?? 0 : cachedThreads ?? threads[pr.number] ?? 0;
        threads[pr.number] = count;
        if (!inbox && this.prObservations) {
          const pull = pullKey(info.repo, pr.number), cached = this.movedPulls[pull];
          const source = listed.has(pr.number) ? data && !data.listFailed : cached?.pr && !cached.error;
          if (source && !this.prObservations.has(pull)) {
            const merged = pr.state === "MERGED" || Boolean(pr.mergedAt), state = { merged };
            if (!merged && pr.state === "OPEN") {
              if (listed.has(pr.number) ? Object.hasOwn(data?.threads ?? {}, pr.number) : cached?.threads != null) state.threads = count;
              if (Object.hasOwn(pr, "statusCheckRollup")) state.failing = pullProblems(pr, 0)?.failing ?? [];
              if (Object.hasOwn(pr, "reviewDecision")) state.approved = pr.reviewDecision === "APPROVED";
            }
            const target = item?.space ?? (!item?.name && project ? this.projectSpaces?.get(projectLabel(project.name)) : null);
            const action = { name: "workstreams.open-pr-target", args: { id: target?.id ?? null, name: target?.name ?? item?.name ?? project?.name, machine: target?.machine ?? item?.machine ?? null } };
            this.prObservations.set(pull, { repo: info.repo, number: pr.number, title: pr.title, action, state });
          }
        }
        const waiting = (!inbox || !unfiledStale(pr)) && pr.state !== "MERGED" && pr.state !== "CLOSED" && Boolean(count || pr.reviewDecision === "CHANGES_REQUESTED");
        if (waiting) needsYou.add(`${key}#${pr.number}`);
        sink.push({ repo: info.repo, number: pr.number, title: pr.title, url: pr.url, branch: pr.headRefName ?? null, state: pullIcon(pr, count), threads: count, needsYou: waiting });
      }
      if (draw && pulls.length) {
        const scope = inbox ? "no-workstream" : targetSpace ?? `project-${project.name}`, rowKey = `${scope}-${key}`;
        const heads = new Map();
        for (const pr of available) if (pr.headRefName && (!inbox || pr.state === "OPEN")) {
          if (!heads.has(pr.headRefName)) heads.set(pr.headRefName, new Set());
          heads.get(pr.headRefName).add(pr.number);
        }
        const stacked = new Set(pulls.filter(pr => {
          const parents = heads.get(pr.baseRefName);
          return parents && (parents.size > 1 || !parents.has(pr.number));
        }).map(pr => pr.number));
        const stages = { individual: [], folded: [], archived: [] }, now = Date.now();
        for (const pr of pulls) stages[inbox && unfiledStale(pr, now) ? "archived" : pullStage(pr, now)].push(pr);
        const open = pr => { if (/^https:\/\/github\.com\//i.test(pr.url ?? "")) exec("open", ["--", pr.url]).catch(() => {}); };
        const controls = (element, pr) => element.on_mouse_down("left", () => { this.suppressClick = false; })
          .on_click(() => this.terminalClick(() => open(pr))).on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          const placement = overrides[pullKey(info.repo, pr.number)];
          const space = item?.space || item?.name ? workstreamTarget(item) : null;
          const matches = matchingAgents(pr, info.repo, allLocations, orchestrators, all, focused()?.space, space?.id);
          this.openDialog("pull", { pr, repo: info.repo, space, project, placement, locations: allLocations, matches });
        });
        const icon = pr => pullIcon(pr, pr.state === "MERGED" || pr.state === "CLOSED" ? 0 : threads[pr.number], stacked.has(pr.number));
        const tip = pr => {
          const count = pr.state === "MERGED" || pr.state === "CLOSED" ? 0 : threads[pr.number];
          return `${info.repo} #${pr.number}: ${pr.title}${count ? ` · ${count} ${count === 1 ? "thread" : "threads"} to answer` : ""}`;
        };
        const listKey = stage => JSON.stringify([scope, key, stage]);
        const lists = this.pullLists ??= new Set();
        const groupChip = (stage, mark) => div().id(`pull-${stage}-${rowKey}`).px(5).py(2).rounded(5).flex_none()
          .text_size(10.5).text_color(t.muted).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_event, cx) => {
            const id = listKey(stage);
            if (lists.has(id)) lists.delete(id); else lists.add(id);
            cx.notify();
          }).child(`${mark} ${stages[stage].length}`);
        const counts = [
          ...(stages.folded.length ? [groupChip("folded", "✅")] : []),
          ...(stages.archived.length ? [groupChip("archived", "🗄")] : []),
        ];
        for (const pr of stages.individual) {
          const mark = icon(pr);
          rows.push(controls(h_flex().id(`pull-row-${rowKey}-${pr.number}`).pl(28 + 12 * depth).pr(8).py(3).gap(6)
            .flex_none().items_center().rounded(6).text_size(12).text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.hover)).tooltip(tip(pr))
            .child(div().w(16).flex_none().child(mark))
            .child(div().flex_none().text_color(t.muted).child(pullLabel(pr)))
            .child(div().flex_1().min_w(0).truncate().child(pr.title ?? ""))
            .child(div().flex_none().text_size(10.5).text_color(t.dim).child(pullWaiting(mark))), pr));
        }
        if (counts.length) rows.push(h_flex().id(`pulls-${rowKey}`).pl(28 + 12 * depth).pr(8).py(2).gap(4).flex_none().children(counts));
        for (const stage of ["folded", "archived"]) {
          if (!lists.has(listKey(stage)) || !stages[stage].length) continue;
          const dateFor = pr => inbox ? pr.updatedAt : pr.mergedAt || pr.closedAt;
          const sorted = [...stages[stage]].sort((a, b) => Date.parse(dateFor(b)) - Date.parse(dateFor(a)));
          for (const pr of sorted) {
            const merged = new Date(dateFor(pr)), date = `${MONTHS[merged.getMonth()]} ${merged.getDate()}`;
            rows.push(controls(h_flex().id(`pull-list-${rowKey}-${pr.number}`).pl(28 + 12 * depth).pr(8).py(2).gap(5).flex_none().items_center()
              .text_size(10.5).text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(tip(pr))
              .child(div().flex_none().child(`${pullLabel(pr)} ${icon(pr)}`))
              .child(div().flex_1().min_w(0).truncate().child(pr.title))
              .child(div().flex_none().child(date)), pr));
          }
        }
      }
      if (data?.error && !error) error = data.error;
    }
    if (draw && error) rows.push(div().pl(28 + 12 * depth).pr(8).pb(4).text_size(11).text_color(t.dim).truncate()
      .tooltip(error).child("GitHub PRs unavailable"));
    return rows;
  }

  togglePrsFold(key) {
    const keys = foldKeys(shared("workstreams.prsCollapsed"));
    if (keys.has(key)) keys.delete(key); else keys.add(key);
    setShared("workstreams.prsCollapsed", [...keys]);
  }

  // Open PRs, and how many wait on you, so a folded header still says what needs you.
  prsCounts(counts, t) {
    return h_flex().flex_none().gap(6).items_center().text_size(12)
      .child(div().child(String(counts.open)))
      .when(counts.you > 0, el => el.child(div().text_color(stateColor(t, "blocked")).child(`✍️ ${counts.you}`)));
  }

  prsTip(counts) {
    return `${counts.open} open${counts.you ? ` · ${counts.you} waiting on you` : ""}`;
  }

  // The PRs tab's project (or task) header: a click folds it, right-click is its space's menu.
  prsGroupRow(group, key, entry, project, closed, counts, t) {
    const space = entry?.item.space;
    return h_flex().id(`prs-group-${space?.id ?? group.name}`).h(45).px(8).pt(4).gap(6).flex_none().items_center().rounded(7).cursor_pointer()
      .hover(s => s.bg(t.hover)).text_size(20).line_height("26px").font_black().text_color(t.accent).tooltip(this.prsTip(counts))
      .on_mouse_down("left", () => { this.suppressClick = false; })
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        if (entry) this.spaceMenu(entry, group.tasks ? null : project, space ? { label: group.tasks ? "Go to task" : "Go to project", id: space.id } : null, group.tasks, group.tasks ? [entry] : spaceTree(group), !group.tasks);
        else { const archiveKey = archivedProjectKey(group.name); this.openDialog("project", { project, archiveKey, archived: Boolean(archivedWorkstreams()[archiveKey]), doneTargets: this.doneTargets(spaceTree(group)) }); }
      })
      .on_click(() => this.terminalClick(() => this.togglePrsFold(key)))
      .child(svg(`mods/workspace-chrome/chevron-${closed ? "right" : "down"}.svg`).size(15).flex_none())
      .child(div().flex_1().min_w(0).truncate().child(group.tasks ? space?.name ?? group.name : group.name))
      .child(this.prsCounts(counts, t));
  }

  prsSpaceRow(entry, closed, counts, t) {
    const space = entry.item.space, key = workstreamKey(entry.item);
    return h_flex().id(`prs-space-${rowId(entry.item)}`).h(30).pl(8 + 12 * entry.depth).pr(8).gap(6).flex_none().items_center().rounded(8).cursor_pointer()
      .text_size(15).font_bold().text_color(t.ansi5 ?? t.accent).hover(s => s.bg(t.hover)).tooltip(this.prsTip(counts))
      .on_mouse_down("left", () => { this.suppressClick = false; })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.spaceMenu(entry, null, space ? { label: "Go to workstream", id: space.id } : null); })
      .on_click(() => this.terminalClick(() => this.togglePrsFold(key)))
      .child(svg(`mods/workspace-chrome/chevron-${closed ? "right" : "down"}.svg`).size(15).flex_none())
      .child(div().flex_1().min_w(0).truncate().child(entry.item.label))
      .child(this.prsCounts(counts, t));
  }

  // Nested workstreams in the PRs tab: a header counts and folds everything under it.
  prsNested(items, isShut, t) {
    const rows = [];
    for (let index = 0; index < items.length; index++) {
      const { entry, found, own } = items[index], sum = { ...own };
      let end = index + 1, any = found.length > 0;
      for (; end < items.length && items[end].entry.depth > entry.depth; end++) {
        sum.open += items[end].own.open;
        sum.you += items[end].own.you;
        any ||= items[end].found.length > 0;
      }
      if (!any) continue;
      const shut = isShut(workstreamKey(entry.item));
      rows.push(this.prsSpaceRow(entry, shut, sum, t), ...(shut ? [] : found));
      if (shut) index = end - 1;
    }
    return rows;
  }

  render(cx) {
    if (this.dialog) return this.dialog.render(cx);
    const revision = shared("workstreams.registryRevision");
    if (!checking() && revision !== this.registryRevision) { this.registryRevision = revision; this.scanRegistry(cx); }
    const t = theme(), layouts = machines(), allSpaces = spaces(), all = terminals(), ps = panes();
    const unavailable = new Set(layouts.filter(machine => machine.layout === "unavailable").map(machine => machine.name ?? null));
    const layoutByMachine = new Map(layouts.map(machine => [machine.name ?? null, machine.layout]));
    const deleting = new Set(shared("workstreams.deleting") ?? []), present = new Set(allSpaces.map(space => space.id));
    const closing = shared("workstreams.deleting") ?? [];
    if (!checking() && closing.length) {
      const remaining = closing.filter(id => present.has(id));
      if (remaining.length !== closing.length) setShared("workstreams.deleting", remaining);
    }
    const ss = allSpaces.filter(space => !deleting.has(space.id) && !unavailable.has(space.machine ?? null));
    const onlineSpaceIds = new Set(ss.filter(space => {
      const machine = space.machine ?? null, state = layoutByMachine.get(machine);
      return state === "ready" || (machine === null && state === undefined);
    }).map(space => space.id));
    const tabMachines = new Map(ss.flatMap(space => (space.tabs ?? []).map(tab => [tab.id, space.machine])));
    const tabSpaces = new Map(ss.flatMap(space => (space.tabs ?? []).map(tab => [tab.id, space])));
    const paneBranches = new Map();
    for (const pane of ps) {
      if (!pane.terminal || !pane.cwd || !tabMachines.has(pane.tab)) continue;
      const key = keyFor(tabMachines.get(pane.tab), pane.cwd);
      const previous = this.paneBranches.get(pane.pane);
      const cached = this.places[key];
      if ((previous && previous.key === key && previous.branch !== pane.branch)
          || ((!previous || previous.key !== key) && cached && typeof pane.branch === "string" && cached.branch !== pane.branch)) {
        this.placeVersions.set(key, (this.placeVersions.get(key) ?? 0) + 1);
        if (cached) cached.at = 0;
      }
      paneBranches.set(pane.pane, { key, branch: pane.branch });
    }
    this.paneBranches = paneBranches;
    const terminalByAddress = new Map(all.map(terminal => [terminal.address, terminal]));
    const paneOrder = new Map(ps.map((pane, index) => [pane.pane, index]));
    const rawAgents = agents(), agentByAddress = new Map(rawAgents.map(agent => [agent.address, agent]));
    const savedAcks = shared("workstreams.acks") ?? {};
    let acks = savedAcks;
    const forgetAck = address => { if (acks === savedAcks) acks = { ...savedAcks }; delete acks[address]; };
    const machineLayouts = new Map(layouts.map(machine => [machine.name ?? null, machine.layout]));
    const listedMachines = new Set(allSpaces.map(space => space.machine ?? null));
    for (const [address, ack] of Object.entries(savedAcks)) {
      const agent = agentByAddress.get(address), terminal = terminalByAddress.get(address);
      if (!ack || (terminal?.state && terminal.state !== "live") || (agent && (agent.status === "working" || (terminal && ack.token !== ackToken(agent, terminal))))) forgetAck(address);
      else if (!agent) {
        const machine = address.includes("/") ? address.slice(0, address.indexOf("/")) : null;
        if (machineLayouts.get(machine) === "ready" && (machine === null || listedMachines.has(machine))) forgetAck(address);
      }
    }
    const win = window(), focus = !win || win.active === false || win.visible === false ? null : focused();
    const focusedTerminal = focus?.pane ? (focus.shown ?? focus.terminal) : null;
    if (!checking() && focusedTerminal && focusedTerminal !== this.lastFocusedTerminal) {
      const agent = agentByAddress.get(focusedTerminal), terminal = terminalByAddress.get(focusedTerminal);
      const status = agent && (!terminal?.state || terminal.state === "live") && effectiveStatus(agent, terminal, acks);
      if (status === "urgent" || status === "blocked") {
        if (acks === savedAcks) acks = { ...savedAcks };
        acks[focusedTerminal] = { kind: "checked", token: ackToken(agent, terminal) };
      }
    }
    this.lastFocusedTerminal = focusedTerminal;
    if (!checking() && acks !== savedAcks) setShared("workstreams.acks", acks);
    const rawOrchestrators = rawAgents.filter(agent => onlineSpaceIds.has(agent.space) && !terminalByAddress.get(agent.address)?.parent).map(agent => {
      const status = agentStatus(agent, terminalByAddress.get(agent.address));
      return status === agent.status ? agent : { ...agent, status };
    });
    const orchestrators = rawAgents.filter(agent => onlineSpaceIds.has(agent.space) && !terminalByAddress.get(agent.address)?.parent).map(agent => {
      const status = effectiveStatus(agent, terminalByAddress.get(agent.address), acks);
      return status === agent.status ? agent : { ...agent, status };
    });
    const bySpace = new Map();
    for (const agent of orchestrators) {
      if (!bySpace.has(agent.space)) bySpace.set(agent.space, []);
      bySpace.get(agent.space).push(agent);
    }
    this.agentsBySpace = bySpace;
    this.agentsByAddress = new Map(orchestrators.map(agent => [agent.address, agent]));
    const agentAddresses = new Set(orchestrators.map(agent => agent.address));
    const shellsBySpace = new Map();
    for (const pane of ps) {
      const space = tabSpaces.get(pane.tab), terminal = terminalByAddress.get(pane.terminal);
      if (!space || !onlineSpaceIds.has(space.id) || !pane.terminal || agentAddresses.has(pane.terminal) || terminal?.parent) continue;
      if (!shellsBySpace.has(space.id)) shellsBySpace.set(space.id, []);
      shellsBySpace.get(space.id).push(pane);
    }
    const blocked = orchestrators.filter(agent => agent.status === "blocked" || agent.status === "urgent").length;
    if (!checking()) this.announceUrgent(orchestrators, terminalByAddress);
    const needsYou = new Set();
    const folded = foldKeys(shared("workstreams.collapsed")), expanded = foldKeys(shared("workstreams.expanded"));
    if (!checking()) reconcilePendingProjects(ss);
    const overrides = projectOverrides();
    const availableMachines = new Set(ss.map(space => space.machine ?? null));
    if (!checking() && layouts.length && layouts.every(machine => machine.layout === "ready")) {
      const ids = new Set(ss.map(space => space.id));
      const entries = Object.entries(overrides).filter(([id]) => {
        if (ids.has(id)) return true;
        const slash = id.indexOf("/"), machine = slash < 0 ? null : id.slice(0, slash);
        return !availableMachines.has(machine);
      });
      if (entries.length !== Object.keys(overrides).length) setShared("workstreams.projects", Object.fromEntries(entries));
    }
    if (!checking() && this.registryReady) this.reconcileRegistry(ss, overrides);
    const priorKnown = knownWorkstreams();
    const groups = groupSpaces(ss, this.notes, overrides, promotedProjects(), priorKnown, taskRoots());
    const blockedNames = new Set(Object.values(pendingRenames(allSpaces)).flatMap(request => request.oldKeys ?? []));
    const remembered = checking() ? priorKnown : rememberWorkstreams(groups, blockedNames, this.registryReady);
    for (const group of groups) {
      const visit = node => {
        const item = node.item, machine = item.space?.machine ?? item.machine ?? null;
        item.offline = (layoutByMachine.has(machine) && layoutByMachine.get(machine) !== "ready")
          || (machine !== null && (layoutByMachine.get(machine) !== "ready" || !availableMachines.has(machine)));
        for (const child of node.children) visit(child);
      };
      for (const node of spaceTree(group)) visit(node);
    }
    if (!checking() && layouts.length && layouts.every(machine => machine.layout === "ready")) this.promote(groups, ss, cx);
    if (!checking()) reconcilePrPlacements(ss);
    const savedPulls = shared("workstreams.prs");
    let pullOverrides = savedPulls && typeof savedPulls === "object" && !Array.isArray(savedPulls) ? savedPulls : {};
    if (!checking() && this.registryReady && Object.keys(pullOverrides).length) {
      const ready = layouts.length > 0 && layouts.every(machine => machine.layout === "ready");
      const bySpace = new Map(), byWorkstream = new Map();
      if (Object.values(pullOverrides).some(placement => placement?.space)) for (const group of groups) {
        const visit = node => {
          const item = node.item;
          const identity = workstreamKey({ space: null, name: workstreamName(item), group: group.name, machine: item.space?.machine ?? item.machine ?? null });
          const target = { id: item.space?.id ?? identity, name: workstreamName(item), group: group.name, machine: item.space?.machine ?? item.machine ?? null };
          bySpace.set(target.id, target);
          byWorkstream.set(identity, byWorkstream.has(identity) ? null : target);
          for (const child of node.children) visit(child);
        };
        for (const node of spaceTree(group)) visit(node);
      }
      let reconciled = pullOverrides;
      for (const [key, placement] of Object.entries(pullOverrides)) {
        if (!placement?.space) continue;
        const remembered = placement.workstream;
        const identity = remembered && workstreamKey({ space: null, name: remembered.name, group: remembered.group, machine: remembered.machine });
        const target = bySpace.get(placement.space) ?? (identity && byWorkstream.get(identity));
        if (!target) continue;
        if (placement.space !== target.id || remembered?.name !== target.name || remembered?.group !== target.group || (remembered?.machine ?? null) !== target.machine) {
          if (reconciled === pullOverrides) reconciled = { ...pullOverrides };
          reconciled[key] = { ...placement, space: target.id, workstream: { name: target.name, group: target.group, machine: target.machine } };
        }
      }
      const entries = prunePullOverrides(reconciled, new Set(bySpace.keys()), ready, key => {
        const [repo, number] = key.split("#");
        return this.repos[repoKey(repo)]?.pulls.find(pr => pr.number === Number(number)) ?? this.movedPulls[key]?.pr;
      });
      if (reconciled !== pullOverrides || Object.keys(entries).length !== Object.keys(pullOverrides).length) setShared("workstreams.prs", entries);
      pullOverrides = entries;
    }
    for (const placement of Object.values(pullOverrides)) {
      if (typeof placement?.project !== "string" || groups.some(group => !group.tasks && projectLabel(group.name) === projectLabel(placement.project))) continue;
      const note = this.notes.find(note => note.type === "project-index" && projectLabel(note.file) === projectLabel(placement.project)) ?? null;
      groups.push({ name: note?.file ?? placement.project, tasks: false, projectNote: note, items: [] });
    }
    // A project note with links has a project row even without an open space.
    for (const note of this.notes) {
      if (note.type !== "project-index" || !linkedPulls(note).length || groups.some(group => !group.tasks && projectLabel(group.name) === projectLabel(note.file))) continue;
      groups.push({ name: note.file, tasks: false, projectNote: note, items: [] });
    }
    const orderedGroups = sortGroups(groups.flatMap(group => group.tasks ? group.items.map(item => ({ ...group, items: [item] })) : [group]), ss);
    const orders = new Map(orderedGroups.map(group => [group, treeOrder(group, folded, expanded)]));
    this.projectSpaces = new Map(orderedGroups.filter(group => !group.tasks).map(group => [projectLabel(group.name), mainItem(group)?.space ?? null]));
    const archived = archivedWorkstreams(), archiveItems = new Map(), archiveRoots = [], archiveProjects = new Set();
    const archiveOwners = new Map(), itemGroups = new Map();
    if (Object.keys(archived).length) for (const record of Object.values(remembered)) {
      if (record?.spaceId && typeof record.name === "string") archiveOwners.set(knownKey(record.machine, record.spaceId), record);
    }
    for (const group of orderedGroups) {
      const projectKey = archivedProjectKey(group.name), projectArchived = !group.tasks && Boolean(archived[projectKey]);
      if (projectArchived) {
        archiveProjects.add(group);
        if (!mainItem(group)) archiveRoots.push({ group, entry: null });
      }
      for (const entry of orders.get(group)) {
        itemGroups.set(entry.item, group.name);
        const inherited = entry.parent && archiveItems.get(entry.parent.item);
        const itemKey = archivedItemKey(entry.item, remembered, archived, archiveOwners);
        const key = projectArchived ? projectKey : inherited || (archived[itemKey] ? itemKey : null);
        if (!key) continue;
        archiveItems.set(entry.item, key);
        if (!inherited && (!projectArchived || entry.depth === 0)) archiveRoots.push({ group, entry });
      }
    }
    this.archiveItems = archiveItems;
    this.itemGroups = itemGroups;
    // Deletion sees closing spaces and freshly reconciled records, even if the sidebar does not.
    const deletionGroups = deleting.size || remembered !== priorKnown
      ? groupSpaces(allSpaces.filter(space => !unavailable.has(space.machine ?? null)), this.notes, overrides, promotedProjects(), remembered, taskRoots()) : groups;
    const unsafeAliases = new Set(), unsafeDeletes = new Set(), deletionTargets = new Set(), unsafeNodes = new Set(), archivedDeleteNodes = new Set();
    for (const group of deletionGroups === groups ? groups : [...groups, ...deletionGroups]) for (const alias of [...(group.mergedKnownKeys ?? []), ...(group.hiddenRenameAliases ?? [])]) {
      const record = remembered[alias.key];
      if (archived[alias.key] || (record?.archiveId && archived[`space:${record.archiveId}`]) || record?.spaceId) unsafeAliases.add(alias.owner);
    }
    const listedForDeletion = new Set(allSpaces.map(space => space.machine ?? null)), unfolded = new Set();
    for (const group of deletionGroups) {
      if (group.tasks) continue;
      const entries = orders.get(group) ?? treeOrder(group, unfolded), projectArchived = Boolean(archived[archivedProjectKey(group.name)]);
      for (const { item, parent } of entries) if (projectArchived || (parent && archivedDeleteNodes.has(parent.item)) || archived[archivedItemKey(item, remembered, archived, archiveOwners)]) archivedDeleteNodes.add(item);
      for (let index = entries.length - 1; index >= 0; index--) {
        const { item, parent } = entries[index], machine = item.space?.machine ?? item.machine ?? null;
        const identity = knownKey(machine, workstreamName(item)), layout = layoutByMachine.get(machine);
        if (remembered[identity]) deletionTargets.add(identity);
        const offline = layout === "unavailable" || layout === "loading" || (machine !== null && (layout !== "ready" || !listedForDeletion.has(machine)));
        if (item.space || offline || archivedDeleteNodes.has(item) || unsafeAliases.has(identity) || unsafeNodes.has(item)) {
          unsafeDeletes.add(identity);
          if (parent) unsafeNodes.add(parent.item);
        }
      }
    }
    const archivedSpaces = new Set([...archiveItems.keys()].map(item => item.space?.id).filter(Boolean));
    // One bottom-up pass: folder and folded-row rollups never scan descendants per row.
    const rollups = new Map(), groupStatuses = new Map();
    for (const group of orderedGroups) {
      const entries = orders.get(group);
      let groupStatus = null;
      for (let index = entries.length - 1; index >= 0; index--) {
        const entry = entries[index], item = entry.item;
        let own = null;
        if (!archiveItems.has(item)) for (const agent of bySpace.get(item.space?.id) ?? []) own = stronger(own, agent.status);
        const subtree = stronger(own, rollups.get(item)?.subtree ?? null);
        rollups.set(item, { own, subtree });
        groupStatus = stronger(groupStatus, own);
        if (entry.parent) {
          const parent = entry.parent.item, previous = rollups.get(parent)?.subtree ?? null;
          rollups.set(parent, { subtree: stronger(previous, subtree) });
        }
      }
      groupStatuses.set(group, groupStatus);
    }
    const selection = statusSelection(shared("workstreams.statusFilter")), selectedStatuses = new Set(selection);
    const machineFilter = machineSelection(shared("workstreams.machineFilter")), selectedMachines = new Set(machineFilter);
    const machineActive = machineFilter.length > 0, statusActive = selection.length > 0;
    const violinActive = shared("workstreams.orchestratorFilter") === true;
    const selectionKey = JSON.stringify([selection, machineFilter, violinActive]);
    if (this.statusSelectionKey !== selectionKey) { this.statusSelectionKey = selectionKey; this.statusRevealed = new Set(); }
    const query = (this.searchInput?.value() ?? "").trim().toLowerCase(), filterActive = statusActive || machineActive || violinActive || Boolean(query);
    const paneSpaces = new Map(ps.map(pane => [pane.terminal, tabSpaces.get(pane.tab)?.id]));
    const violinAddresses = new Set(), violinSpaces = new Set();
    for (const terminal of all) {
      if (terminal.parent || terminal.labels?.["workstreams.role"] !== "orchestrator" || (terminal.state && terminal.state !== "live")) continue;
      const space = agentByAddress.get(terminal.address)?.space ?? paneSpaces.get(terminal.address);
      if (!onlineSpaceIds.has(space) || archivedSpaces.has(space)) continue;
      violinAddresses.add(terminal.address);
      violinSpaces.add(space);
    }
    const machineCounts = new Map(), itemMachines = new Map();
    for (const group of orderedGroups) for (const { item } of orders.get(group)) {
      const machine = item.space?.machine ?? item.machine ?? null;
      const record = remembered[knownKey(machine, workstreamName(item))];
      const real = Boolean(item.space || record?.hadSpace || record?.spaceId);
      itemMachines.set(item, real ? machine : undefined);
      if (real && !archiveItems.has(item)) machineCounts.set(machine, (machineCounts.get(machine) ?? 0) + 1);
    }
    const counts = { all: 0, blocked: 0, checked: 0, done: 0, working: 0, idle: 0 };
    const filteredAgents = new Map();
    for (const space of ss) {
      if (!onlineSpaceIds.has(space.id) || archivedSpaces.has(space.id)) continue;
      const matching = [];
      for (const agent of bySpace.get(space.id) ?? []) {
        const status = filterStatus(agent.status);
        if (Object.hasOwn(counts, status) && status !== "all") { counts[status]++; counts.all++; }
        if (selectedStatuses.has(status) && (!violinActive || violinAddresses.has(agent.address))) matching.push(agent);
      }
      filteredAgents.set(space.id, matching);
    }
    // A bottom-up pass retains matching rows and their ancestors without scanning subtrees per row.
    const statusMatches = new Map(), statusBranches = new Set(), statusGroups = new Set(), machineRollups = new Map();
    if (filterActive) for (const group of orderedGroups) {
      const entries = orders.get(group);
      for (let index = entries.length - 1; index >= 0; index--) {
        const entry = entries[index], item = entry.item, machine = itemMachines.get(item);
        const machineMatch = machine !== undefined && (!machineActive || selectedMachines.has(machine));
        const subtree = stronger(machineMatch ? rollups.get(item)?.own ?? null : null, machineRollups.get(item) ?? null);
        if (entry.parent) machineRollups.set(entry.parent.item, stronger(machineRollups.get(entry.parent.item) ?? null, subtree));
        const match = !archiveItems.has(item) && (!query || workstreamName(item).toLowerCase().includes(query))
          && (!machineActive || machineMatch) && (!violinActive || violinSpaces.has(item.space?.id))
          && (!statusActive || (!item.offline && ((filteredAgents.get(item.space?.id)?.length ?? 0) > 0
            || (!violinActive && entry.closed && selectedStatuses.has(filterStatus(machineActive ? subtree : rollups.get(item)?.subtree))))));
        statusMatches.set(item, match);
        if (!archiveItems.has(item) && (match || statusBranches.has(item))) {
          statusBranches.add(item);
          statusGroups.add(group);
          if (entry.parent) statusBranches.add(entry.parent.item);
        }
      }
    }
    const rail = (this.width ?? find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;
    // The rail has no room for tabs, so it always shows Projects.
    const prsTab = !rail && shared("workstreams.tab") === "prs";
    const displayed = [];
    const order = [];
    const rows = [];
    const visibleDropTargets = new Set();
    const visible = !checking() && window()?.visible;
    if (!checking()) for (const account of new Set((this.ghAccounts ?? new Map()).values())) {
      if (visible || !this.searchPulls?.has(account.toLowerCase())) this.requestSearchPulls(account);
    }
    this.searched = this.searchedRepos();
    this.prObservations = new Map();
    const placed = new Set();
    const collectPlaced = pulls => { for (const pr of pulls) placed.add(pullKey(pr.repo, pr.number)); };
    const allLocations = [], locationsBySpace = new Map(), requested = new Set();
    for (const pane of ps) {
      const space = tabSpaces.get(pane.tab);
      if (!space || !pane.terminal || !pane.cwd) continue;
      const key = keyFor(space.machine, pane.cwd);
      if (!requested.has(key)) {
        requested.add(key);
        if (!checking() && (visible || !this.places[key])) this.requestPlace(space.machine, pane.cwd);
      }
      const cached = this.places[key];
      if (!cached) continue;
      const location = { ...cached, branch: typeof pane.branch === "string" ? pane.branch : cached.branch, terminal: pane.terminal, cwd: pane.cwd, machine: space.machine, space: space.id, spaceName: space.name };
      allLocations.push(location);
      if (!locationsBySpace.has(space.id)) locationsBySpace.set(space.id, []);
      locationsBySpace.get(space.id).push(location);
    }
    if (!checking() && this.nudgeAgents !== false) this.nudgeOwners(allLocations, rawOrchestrators, all, cx);
    // An "after" drop lands below the target's whole block: draw its line where that block ends.
    const after = !prsTab && this.drag?.moving && this.hoveredDrop?.place === "after" && this.validDrop(this.hoveredDrop) ? this.hoveredDrop.key : null;
    let pending = null;
    const flush = depth => {
      if (pending === null || (depth !== undefined && depth > pending)) return;
      rows.push(div().id("drop-line").h(2).flex_none().rounded(1).bg(t.accent).when(rail, el => el.mx(8)));
      pending = null;
    };
    const snapshot = { statusFilter: selection, machineFilter, workstreams: [], projects: [], notifications: shared("workstreams.notifications") ?? [] };
    // The PRs tab folds on its own key, so folding in one tab leaves the other alone.
    const prsFolded = foldKeys(shared("workstreams.prsCollapsed"));
    // See PRs narrows the PRs tab to one project, or to one space and what's nested under it.
    const savedFilter = shared("workstreams.prsFilter");
    const filter = prsTab && savedFilter && typeof savedFilter === "object"
      && ((typeof savedFilter.space === "string" && ss.some(space => space.id === savedFilter.space))
        || (typeof savedFilter.workstream === "string" && orderedGroups.some(group => orders.get(group).some(entry => !entry.item.space && workstreamKey(entry.item) === savedFilter.workstream)))
        || (typeof savedFilter.project === "string" && orderedGroups.some(group => !group.tasks && projectLabel(group.name) === projectLabel(savedFilter.project)))) ? savedFilter : null;
    // See PRs opens what it names: on its first render, the target and its group unfold.
    const reveal = new Set();
    const prsShut = key => prsFolded.has(key) && !reveal.has(key);
    const tally = (pulls, into = { open: 0, you: 0 }) => {
      for (const pr of pulls) if (pr.state !== "✅" && pr.state !== "×") {
        into.open++;
        if (needsYou.has(`${repoKey(pr.repo)}#${pr.number}`)) into.you++;
      }
      return into;
    };
    for (const group of orderedGroups) {
      const project = group.tasks ? null : { name: group.name, note: group.projectNote };
      const hasLinkedPulls = Boolean(group.projectNote && linkedPulls(group.projectNote).length);
      const main = mainItem(group);
      const entries = orders.get(group);
      // The PRs tab lists every placed PR under its project and workstream, whatever Projects folds.
      // Projects draws none; it still places them, for the badge and No workstream.
      const section = [], nested = [], counts = { open: 0, you: 0 };
      const head = group.tasks ? entries.find(entry => entry.depth === 0) : main && entries.find(entry => entry.item === main);
      const groupKey = head ? workstreamKey(head.item) : projectLabel(group.name);
      // See PRs: a project filter keeps the whole group; a space filter keeps that space and what's nested under it.
      const groupShown = !filter || (Boolean(filter.project) && !group.tasks && projectLabel(group.name) === projectLabel(filter.project));
      let listed = false, filterDepth = null;
      const hintData = new Map(), hintRows = new Map(), hintChildren = new Map();
      if (project && !main) {
        // Projects draws no PRs but still owns the badge and nudges, so every row refreshes.
        const closed = folded.has(projectLabel(group.name)), fresh = visible;
        const showGroup = !archiveProjects.has(group) && (!filterActive || statusGroups.has(group));
        if (!prsTab && showGroup && (!rail || entries.length)) {
          const header = this.projectRow(group, closed, t, rail, groupStatuses.get(group));
          if (filterActive && !(violinActive && statusGroups.has(group)) && !(statusActive && !machineActive && !query && closed && selectedStatuses.has(filterStatus(groupStatuses.get(group))))) header.opacity(0.5);
          rows.push(header);
          visibleDropTargets.add(`group:${group.name}`);
        }
        if (after === `group:${group.name}` && showGroup) pending = 0;
        const pulls = [], tickets = [];
        rows.push(...this.ticketRows([group.projectNote], `project-${group.name}`, t, visible && !prsTab && !rail && !closed && showGroup, !prsTab && !rail && !closed && showGroup, 0, tickets));
        const found = this.pullRows(group.projectNote ? { note: group.projectNote } : null, [], t, fresh, needsYou, prsTab && groupShown, allLocations, orchestrators, all, project, pullOverrides, 0, pulls);
        section.push(...found);
        listed = found.length > 0;
        if (groupShown) tally(pulls, counts);
        collectPlaced(pulls);
        snapshot.projects.push({ name: group.name, note: group.projectNote?.path ?? null, pulls, tickets, hasLinkedPulls, archived: archiveProjects.has(group) });
      }
      for (const entry of entries) {
        const { item, depth, hidden, closed } = entry;
        flush(depth);
        const locations = locationsBySpace.get(item.space?.id) ?? [];
        const projectNote = main === item && group.projectNote?.links?.length ? group.projectNote : null;
        const pullItem = !projectNote || item.note === projectNote ? item : { ...item, note: item.note
          ? { ...item.note, links: [...(item.note.links ?? []), ...(projectNote.links ?? [])] } : projectNote };
        const pulls = [], tickets = [], projectPulls = [];
        if (filter?.space || filter?.workstream) {
          if (filterDepth !== null && depth <= filterDepth) filterDepth = null;
          if ((filter.space && item.space?.id === filter.space) || (filter.workstream && !item.space && workstreamKey(item) === filter.workstream)) {
            filterDepth = depth;
            if (filter.reveal) reveal.add(groupKey).add(workstreamKey(item));
          }
        }
        const shown = prsTab && (groupShown || filterDepth !== null), fresh = visible;
        const pullRows = this.pullRows(pullItem, locations, t, fresh, needsYou, shown, allLocations, orchestrators, all, project, pullOverrides, depth, pulls);
        const projectPullRows = project && depth === 0
          ? this.pullRows(null, [], t, fresh, needsYou, shown, allLocations, orchestrators, all, project, pullOverrides, depth, projectPulls) : [];
        collectPlaced(pulls);
        collectPlaced(projectPulls);
        if (project && depth === 0) snapshot.projects.push({ name: group.name, note: group.projectNote?.path ?? null, pulls: projectPulls, tickets: [], hasLinkedPulls, archived: archiveProjects.has(group) || Boolean(main && archiveItems.has(main)) });
        const rowShown = !archiveItems.has(item) && (!filterActive || statusBranches.has(item));
        if (after === workstreamKey(item) && !hidden && rowShown) pending = depth;
        const ticketRows = this.ticketRows(main === item ? [item.note, group.projectNote] : [item.note], `space-${rowId(item)}`, t, visible && !prsTab && !rail && !hidden && !closed && rowShown, !prsTab && !rail && !hidden && !closed && rowShown, depth, tickets);
        const members = bySpace.get(item.space?.id) ?? [], shells = shellsBySpace.get(item.space?.id) ?? [];
        if (!prsTab && !rail) hintData.set(item, { pulls: pulls.length + projectPulls.length, merged: pulls.every(pr => pr.state === "✅") && projectPulls.every(pr => pr.state === "✅"), busy: item.offline || members.some(agent => !settled(agent.status)) });
        const rowStatus = project && depth === 0 ? groupStatuses.get(group)
          : !item.space || !item.space.tabs?.length || (closed && entry.children.length) ? rollups.get(item)?.subtree ?? null : rollups.get(item)?.own ?? null;
        snapshot.workstreams.push({
          space: item.space?.id ?? null, name: workstreamName(item), label: depth === 0 ? (group.tasks ? workstreamName(item) : group.name) : item.label,
          project: project?.name ?? null, parent: entry.parent ? workstreamName(entry.parent.item) : null, machine: item.space?.machine ?? item.machine ?? null,
          offline: Boolean(item.offline), archived: archiveItems.has(item), status: rowStatus, note: item.note?.path ?? null,
          tabs: item.space?.tabs?.length ?? 0, hadSpace: Boolean(remembered[knownKey(item.space?.machine ?? item.machine, workstreamName(item))]?.hadSpace),
          closedAt: remembered[knownKey(item.space?.machine ?? item.machine, workstreamName(item))]?.closedAt ?? null,
          deleteSafe: !group.tasks && deletionTargets.has(knownKey(item.space?.machine ?? item.machine, workstreamName(item))) && !unsafeDeletes.has(knownKey(item.space?.machine ?? item.machine, workstreamName(item))),
          agents: members.map(agent => {
            const terminal = terminalByAddress.get(agent.address);
            return { address: agent.address, label: this.agentLabel(agent, terminal), status: agent.status, glance: publishedGlance(terminal) ?? this.glances?.[agent.address]?.line ?? "" };
          }),
          shells: shells.map(pane => ({ address: pane.terminal, label: pane.name || terminalByAddress.get(pane.terminal)?.name || pane.title || pane.terminal })),
          pulls, tickets,
        });
        if (item.space) order.push({ id: item.space.id, hidden: (hidden && (prsTab || (!query && !violinActive))) || (!prsTab && !rowShown) });
        if (prsTab) {
          // Herdr's agent order is the Projects order, whichever tab is showing.
          if (!hidden) displayed.push(...members.map(agent => agent.address));
          if (!shown) continue;
          const found = [...pullRows, ...projectPullRows];
          tally(pulls, counts);
          tally(projectPulls, counts);
          if (found.length) listed = true;
          if (depth === 0) section.push(...found);
          else nested.push({ entry, found, own: tally(pulls) });
          continue;
        }
        if ((hidden && !query && !violinActive) || !rowShown) continue;
        visibleDropTargets.add(workstreamKey(item));
        const rowKey = workstreamKey(item), revealed = statusActive && this.statusRevealed.has(rowKey);
        const ownMachineShown = (!machineActive || selectedMachines.has(itemMachines.get(item))) && (!violinActive || statusMatches.get(item));
        const shownMembers = !ownMachineShown ? [] : statusActive && !revealed ? filteredAgents.get(item.space?.id) ?? [] : members;
        const shownShells = !ownMachineShown ? [] : statusActive && !revealed ? [] : shells;
        const more = ownMachineShown && statusActive && !revealed ? members.length - shownMembers.length + shells.length : 0;
        const moreRow = () => div().id(`status-more-${rowId(item)}`).pl(rail ? 0 : 28 + 12 * depth).pr(rail ? 0 : 8).py(3).flex_none().text_size(rail ? 9 : 11).text_color(t.dim)
          .cursor_pointer().hover(s => s.text_color(t.foreground)).tooltip("Show all agents and shells in this workstream")
          .on_click((_event, cx) => {
            this.statusRevealed.add(rowKey);
            if (closed) this.setFold(depth === 0 && !group.tasks ? projectLabel(group.name) : rowKey, false, entry.children.length === 0);
            cx?.notify();
          }).child(`${more} more`);
        const state = item.offline ? "offline" : rowStatus;
        if (rail) {
          const space = workstreamTarget(item), key = depth === 0 && !group.tasks ? projectLabel(group.name) : workstreamKey(item);
          const label = depth === 0 ? (group.tasks ? space.name : group.name) : item.label;
          const emoji = EMOJI.exec(label)?.[0];
          const row = h_flex().id(`space-${rowId(item)}`).w(48).h(28).gap(2).items_center().justify_center().rounded(6).cursor_pointer()
            .when(filterActive && !statusMatches.get(item), el => el.opacity(0.5))
            .when(space.active, el => el.bg(t.selected)).when(!space.active, el => el.hover(s => s.bg(t.hover)))
            .tooltip(`${space.name}${itemMachines.get(item) ? ` · ${itemMachines.get(item)}` : ""}${state ? ` · ${statusWord(state)}` : ""}${item.moved ? " · moved" : ""}`)
            .on_click(() => this.terminalClick(() => space.withoutSpace ? this.setFold(key, !closed) : run("space.select", { id: space.id })))
            .child(this.chevron(key, closed, entry.children.length > 0))
            .child(div().text_color(t.muted).child(emoji ?? (space.withoutSpace ? [...label][0] ?? "" : String(space.index))))
            .when(Boolean(state), el => el.child(div().text_color(state === "offline" ? t.muted : stateColor(t, state)).text_size(state === "offline" ? 8 : 10).child(state === "offline" ? "offline" : "●")));
          rows.push(h_flex().justify_center().flex_none().child(this.dropTarget(this.spaceControls(row, entry, group, depth === 0 && project ? project : null, label),
            { key: workstreamKey(item), space, entry, group: group.tasks ? space.name : group.name, project, top: depth === 0 ? this.topBlock(group, space) : null })));
          if (closed && entry.children.length) continue;
          for (const agent of shownMembers) {
            visibleDropTargets.add(`terminal:${agent.address}`);
            displayed.push(agent.address);
            const terminal = terminalByAddress.get(agent.address);
            const label = this.agentLabel(agent, terminal);
            rows.push(h_flex().justify_center().flex_none().child(this.terminalControls(h_flex().id(`agent-${agent.address}`).w(32).h(25).gap(2)
              .items_center().justify_center().rounded(6).cursor_pointer()
              .when(agent.focused, el => el.bg(t.selected)).when(!agent.focused, el => el.hover(s => s.bg(t.hover)))
              .tooltip(`${label}${item.space.machine ? ` · ${item.space.machine}` : ""} · ${statusWord(agent.status)}`).on_click(() => this.terminalClick(() => run("agent.focus", { terminal: agent.address })))
              .child(div().max_w(18).truncate().text_size(10).text_color(t.muted).child(label))
              .child(div().text_size(10).text_color(stateColor(t, agent.status)).child("●")), agent.address, label)));
          }
          for (const pane of shownShells) {
            visibleDropTargets.add(`terminal:${pane.terminal}`);
            rows.push(h_flex().justify_center().child(this.shellRow(pane, terminalByAddress.get(pane.terminal), item.space, t, true)));
          }
          if (more) rows.push(h_flex().justify_center().flex_none().child(moreRow()));
          continue;
        }
        const solo = members.length === 1 ? members[0] : null;
        const foldable = entry.children.length > 0 || members.length > 1 || shells.length > 0 || tickets.length > 0;
        const row = this.spaceRow(entry, group, project, state, t, foldable, filterActive && !statusMatches.get(item), itemMachines.get(item));
        hintRows.set(item, row);
        rows.push(row);
        const terminalRow = (row, address) => {
          rows.push(row);
          visibleDropTargets.add(`terminal:${address}`);
          if (after === `terminal:${address}`) rows.push(div().id("drop-line").h(2).flex_none().rounded(1).bg(t.accent));
        };
        if (closed && entry.children.length && statusActive) continue;
        if (closed && foldable && (!statusActive || revealed)) {
          if (solo && ownMachineShown) {
            displayed.push(solo.address);
            if (visible) this.requestGlance(solo, terminalByAddress.get(solo.address), item.space.machine);
            terminalRow(this.soloAgentRow(solo, terminalByAddress.get(solo.address), t, depth, [solo.pane], item.space.machine), solo.address);
          } else if (ownMachineShown) for (const agent of members) displayed.push(agent.address);
          continue;
        }
        const tabOrder = new Map((item.space?.tabs ?? []).map((tab, index) => [tab.id, index]));
        const terminalsInOrder = [
          ...members.map(agent => ({ agent, tab: agent.tab, pane: agent.pane })),
          ...shells.map(pane => ({ shell: pane, tab: pane.tab, pane: pane.pane })),
        ].sort((a, b) => (tabOrder.get(a.tab) ?? Infinity) - (tabOrder.get(b.tab) ?? Infinity)
          || (paneOrder.get(a.pane) ?? Infinity) - (paneOrder.get(b.pane) ?? Infinity));
        const tabPanes = new Map();
        for (const terminalEntry of terminalsInOrder) {
          if (!ownMachineShown || (terminalEntry.agent && statusActive && !revealed && (!selectedStatuses.has(filterStatus(terminalEntry.agent.status)) || (violinActive && !violinAddresses.has(terminalEntry.agent.address)))) || (terminalEntry.shell && statusActive && !revealed)) continue;
          if (!tabPanes.has(terminalEntry.tab)) tabPanes.set(terminalEntry.tab, []);
          tabPanes.get(terminalEntry.tab).push(terminalEntry.pane);
        }
        for (const terminalEntry of terminalsInOrder) {
          if (!ownMachineShown || (terminalEntry.agent && statusActive && !revealed && (!selectedStatuses.has(filterStatus(terminalEntry.agent.status)) || (violinActive && !violinAddresses.has(terminalEntry.agent.address)))) || (terminalEntry.shell && statusActive && !revealed)) continue;
          const visiblePanes = tabPanes.get(terminalEntry.tab);
          if (terminalEntry.agent) {
            const agent = terminalEntry.agent;
            displayed.push(agent.address);
            if (visible) this.requestGlance(agent, terminalByAddress.get(agent.address), item.space.machine);
            terminalRow(agent === solo ? this.soloAgentRow(agent, terminalByAddress.get(agent.address), t, depth, visiblePanes, item.space.machine)
              : this.agentRow(agent, terminalByAddress.get(agent.address), t, depth, visiblePanes, item.space.machine), agent.address);
          } else {
            const pane = terminalEntry.shell;
            terminalRow(this.shellRow(pane, terminalByAddress.get(pane.terminal), item.space, t, false, depth, visiblePanes), pane.terminal);
          }
        }
        if (more) rows.push(moreRow());
        rows.push(...ticketRows);
      }
      // Each hint covers exactly the subtree that archiving this row would hide.
      if (!prsTab && !rail) for (let index = entries.length - 1; index >= 0; index--) {
        const entry = entries[index], item = entry.item, own = hintData.get(item), child = hintChildren.get(item);
        const summary = { pulls: own.pulls + (child?.pulls ?? 0), merged: own.merged && (child?.merged ?? true), busy: own.busy || Boolean(child?.busy) };
        const row = hintRows.get(item);
        if (row && summary.pulls && summary.merged && !summary.busy) row.child(div().id(`archive-done-${rowId(item)}`).flex_none().text_size(12).cursor_pointer()
          .tooltip("All PRs merged — archive?").on_mouse_down("left", (_event, cx) => cx.stop_propagation())
          .on_click((_event, cx) => {
            cx.stop_propagation();
            // The row may have changed or gained a busy agent since it rendered; then the hint just goes away.
            const key = archivedItemKey(item), closing = archiveScope(key, workstreamTarget(item), null, group.name, this.notes);
            if (closing && !unsettledAgents(closing).length && !sharedArchiveName(key, group.name, this.notes)) archiveRows(key, true, group.tasks ? item.space?.machine ?? item.machine ?? null : undefined, closing, this.notes);
            cx.notify();
          }).child("✅"));
        if (entry.parent) {
          const previous = hintChildren.get(entry.parent.item);
          hintChildren.set(entry.parent.item, { pulls: (previous?.pulls ?? 0) + summary.pulls, merged: (previous?.merged ?? true) && summary.merged, busy: Boolean(previous?.busy || summary.busy) });
        }
      }
      flush();
      if (prsTab && listed) {
        if (filter?.project && groupShown && filter.reveal) reveal.add(groupKey);
        const shut = prsShut(groupKey);
        rows.push(this.prsGroupRow(group, groupKey, head, project, shut, counts, t), ...(shut ? [] : [...section, ...this.prsNested(nested, prsShut, t)]));
      }
    }
    // The reveal is one-shot: drop the unfolded keys from the saved folds, so folding works again.
    if (filter?.reveal && !checking()) {
      setShared("workstreams.prsCollapsed", [...prsFolded].filter(key => !reveal.has(key)));
      const { reveal: _, ...rest } = filter;
      setShared("workstreams.prsFilter", rest);
    }
    const unfiled = [];
    let unfiledCount = 0;
    for (const group of this.searched.values()) {
      const pulls = [...group.pulls.values()].filter(pr => !placed.has(pullKey(group.repo, pr.number)));
      if (!pulls.length) continue;
      unfiledCount += pulls.filter(pr => !unfiledStale(pr)).length;
      unfiled.push({ ...group, unfiled: pulls });
    }
    const searchError = [...(this.searchPulls ?? new Map()).values()].find(record => record.error)?.error;
    const inboxClosed = prsFolded.has(UNFILED_FOLD), inboxShown = prsTab && !filter;
    const inboxRows = [], inboxPulls = [];
    for (const group of unfiled.sort((a, b) => a.repo.localeCompare(b.repo))) {
      const draw = inboxShown && !inboxClosed;
      if (draw) inboxRows.push(div().id(`unfiled-repo-${repoKey(group.repo)}`).pl(28).pr(8).pt(3).pb(3).text_size(13).font_bold().text_color(t.muted).child(group.repo.split("/")[1]));
      inboxRows.push(...this.pullRows(null, [], t, false, needsYou, draw, allLocations, orchestrators, all, null, pullOverrides, 0, inboxPulls, group));
    }
    snapshot.unfiledPulls = inboxPulls;
    if (inboxShown && (unfiled.length || searchError)) {
      // Stale unfiled PRs never need you, so they aren't in needsYou and don't count here.
      const waiting = tally(inboxPulls).you;
      rows.push(h_flex().id("no-workstream").h(45).px(8).pt(4).gap(6).flex_none().items_center().rounded(7).cursor_pointer()
        .tooltip(this.prsTip({ open: unfiledCount, you: waiting }))
        .hover(s => s.bg(t.hover)).text_size(20).line_height("26px").font_black().text_color(t.accent)
        .on_mouse_down("left", () => { this.suppressClick = false; })
        .on_click(() => this.terminalClick(() => this.togglePrsFold(UNFILED_FOLD)))
        .child(svg(`mods/workspace-chrome/chevron-${inboxClosed ? "right" : "down"}.svg`).size(15).flex_none())
        .child(div().flex_1().min_w(0).truncate().child("No workstream"))
        .child(div().text_size(12).child(String(unfiledCount)))
        .when(waiting > 0, el => el.child(div().text_size(12).text_color(stateColor(t, "blocked")).child(`✍️ ${waiting}`))));
    }
    rows.push(...inboxRows);
    if (inboxShown && !inboxClosed && searchError) rows.push(div().id("unfiled-error").pl(28).pr(8).pb(4).text_size(11).text_color(t.dim).truncate()
      .tooltip(searchError).child("GitHub PRs unavailable"));
    if (prsTab && !rows.length) rows.push(div().id("prs-empty").px(8).py(6).text_size(12).text_color(t.dim).child("No pull requests"));
    if (!prsTab && filterActive && !statusGroups.size) {
      const empty = (rail ? v_flex().items_center().text_center().text_size(10) : h_flex().gap(6).text_size(12))
        .id("status-empty").px(rail ? 2 : 8).py(6).flex_none().text_color(t.dim);
      empty.child(rail ? "No" : "No workstreams match")
        .when(rail, el => el.child(div().child("matches")))
        .child(div().id("status-show-all").cursor_pointer().text_color(t.accent).hover(s => s.text_color(t.foreground))
          .on_click((_event, cx) => { if (statusActive) setShared("workstreams.statusFilter", []); if (machineActive) setShared("workstreams.machineFilter", []); if (violinActive) setShared("workstreams.orchestratorFilter", false); this.searchInput?.set_value(""); cx?.notify(); }).child("Show all"));
      rows.push(empty);
    }
    if (!prsTab && !violinActive && archiveRoots.length) {
      const closed = !this.archiveOpen;
      rows.push(h_flex().id("archive-group").h(36).px(8).gap(6).flex_none().items_center().rounded(7).cursor_pointer()
        .text_color(t.muted).hover(s => s.bg(t.hover)).on_click((_event, cx) => { this.archiveOpen = !this.archiveOpen; cx.notify(); })
        .child(svg(`mods/workspace-chrome/chevron-${closed ? "right" : "down"}.svg`).size(15)).child(`Archive ${archiveRoots.length}`));
      if (!closed) for (const { group, entry } of archiveRoots) {
        if (!entry) { rows.push(this.projectRow(group, true, t, rail)); continue; }
        const project = !group.tasks && entry.depth === 0 ? { name: group.name, note: group.projectNote } : null;
        const state = entry.item.offline ? "offline" : rollups.get(entry.item)?.subtree ?? null;
        rows.push(this.spaceRow({ ...entry, archiveKey: archiveItems.get(entry.item) }, group, project, state, t, false, false, itemMachines.get(entry.item), rail));
      }
    }
    if (this.drag?.moving && this.hoveredDrop && (!visibleDropTargets.has(this.hoveredDrop.key)
        || !visibleDropTargets.has(this.drag.terminal ? `terminal:${this.drag.terminal}` : this.drag.key))) this.hoveredDrop = null;
    this.sidebarOrder = order;
    if (this.registryReady) {
      const projectNames = new Set(snapshot.projects.map(project => projectLabel(project.name)));
      for (const note of this.notes) if (note.type === "project-index" && !projectNames.has(projectLabel(note.file))) {
        // Not drawn in the sidebar: listed so delete-project can reach note-only projects.
        snapshot.projects.push({ name: note.file, note: note.path, pulls: [], tickets: [], hasLinkedPulls: Boolean(linkedPulls(note).length), archived: Boolean(archived[archivedProjectKey(note.file)]), shown: false });
        projectNames.add(projectLabel(note.file));
      }
    }
    if (!checking()) this.snapshot = `${JSON.stringify(snapshot, null, 2)}\n`;
    const badge = blocked + needsYou.size ? String(blocked + needsYou.size) : "";
    if (!checking() && this.badge !== badge) { this.badge = badge; setBadge(badge); }
    if (!checking()) setAgentOrder(displayed);
    const button = (id, text, tip, action) => div().id(id).h(26).px(5).flex_none().flex().items_center().justify_center().rounded(6)
      .text_size(11).text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click(action).child(text);
    const tab = (id, text) => {
      const selected = (id === "prs") === prsTab;
      return div().id(`tab-${id}`).h(24).px(7).flex_none().flex().items_center().rounded(6).text_size(11.5).cursor_pointer()
        .text_color(selected ? t.foreground : t.dim).when(selected, el => el.bg(t.selected))
        .when(!selected, el => el.hover(s => s.bg(t.hover).text_color(t.foreground)))
        .on_click((_event, cx) => {
          // Clicking PRs shows every PR, even while See PRs narrowed it.
          if (id === "prs" && shared("workstreams.prsFilter")) setShared("workstreams.prsFilter", null);
          if (!selected) setShared("workstreams.tab", id);
          cx?.notify();
        }).child(text);
    };
    const statusChip = (key, label, count) => {
      const active = key === "all" ? !statusActive : selectedStatuses.has(key);
      return div().id(`status-filter-${key}`).h(22).px(2).flex_none().flex().items_center().rounded(5).text_size(9.5)
        .text_color(count ? (active ? t.foreground : t.muted) : t.dim).when(active, el => el.bg(t.selected))
        .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click((_event, cx) => {
          const current = statusSelection(shared("workstreams.statusFilter"));
          setShared("workstreams.statusFilter", key === "all" ? [] : current.includes(key) ? current.filter(value => value !== key) : [...current, key]);
          cx?.notify();
        }).child(`${label} ${count}`);
    };
    const violinChip = () => div().id("orchestrator-filter").h(22).px(2).flex_none().flex().items_center().rounded(5).text_size(9.5)
      .text_color(violinAddresses.size ? (violinActive ? t.foreground : t.muted) : t.dim).when(violinActive, el => el.bg(t.selected))
      .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Filter spaces with orchestrators")
      .on_click((_event, cx) => { setShared("workstreams.orchestratorFilter", shared("workstreams.orchestratorFilter") !== true); cx?.notify(); })
      .child(`🎻 ${violinAddresses.size}`);
    const machineChip = (machine, label, count, all = false) => {
      const active = all ? !machineActive : selectedMachines.has(machine);
      return div().id(`machine-filter-${all ? "all" : machine === null ? "laptop" : `remote-${machine}`}`).h(22).px(2).flex_none().flex().items_center().rounded(5).text_size(9.5)
        .text_color(active ? t.foreground : t.muted).when(active, el => el.bg(t.selected))
        .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click((_event, cx) => {
          const current = machineSelection(shared("workstreams.machineFilter"));
          setShared("workstreams.machineFilter", all ? [] : current.includes(machine) ? current.filter(value => value !== machine) : [...current, machine]);
          cx?.notify();
        }).child(`${label} ${count}`);
    };
    const machineKeys = [...machineCounts.keys()].sort((a, b) => a === null ? -1 : b === null ? 1 : a.localeCompare(b));
    // Event positions and bounds are window px; layout lengths are divided by zoom.
    const zoom = Number(settings()?.zoom) || 1;
    return v_flex().id("root").relative().track_focus(this.dragHandle).size_full().min_h(0).bg(t.chrome).text_size(13)
      .when(this.drag?.moving, el => el.cursor_grabbing())
      .on_window_mouse_move((event, cx) => this.dragMove(event, cx))
      .on_window_mouse_up("left", (_event, cx) => this.drop(cx))
      .on_mouse_down_out((_event, cx) => this.cancelDrag(cx))
      .on_key_down((event, cx) => { if (event.key === "escape" && this.drag?.moving) { this.cancelDrag(cx); cx.stop_propagation(); } else if (event.key === "escape" && this.searchInput?.value()) { this.searchInput.set_value(""); cx.stop_propagation(); cx.notify(); } })
      .on_size_change((size, cx) => { this.width = size.width; if (rail !== (size.width < 160)) cx.notify(); })
      .child(h_flex().h(31).pl(rail ? 0 : 9).pr(rail ? 0 : 10).flex_none().items_center().gap(2)
        .when(!rail, el => el.child(h_flex().id("tabs").flex_1().min_w(0).gap(2).items_center().child(tab("projects", "Projects")).child(tab("prs", "PRs"))))
        .when(rail, el => el.justify_center())
        .child(button("github", rail ? "G" : "GitHub", "Open the GitHub popup (⌘G)", () => run("mod.open", { name: "github" })))
        .child(button("new-space", rail ? "+" : "+ New", "New project, workstream or task", () => this.openDialog("add"))))
      .when(!rail && !prsTab, el => el.child(h_flex().id("status-filters").h(24).mx(8).mb(3).gap(1).flex_none().items_center().overflow_x_scroll()
        .child(statusChip("all", "All", counts.all)).children(STATUS_FILTERS.map(([key, label]) => statusChip(key, label, counts[key]))).child(violinChip())))
      .when(!rail && !prsTab && machineCounts.size > 1, el => el.child(h_flex().id("machine-filters").h(24).mx(8).mb(3).gap(1).flex_none().items_center().overflow_x_scroll()
        .child(machineChip(null, "All", [...machineCounts.values()].reduce((sum, count) => sum + count, 0), true))
        .children(machineKeys.map(machine => machineChip(machine, machine ?? "Laptop", machineCounts.get(machine))))))
      .when(!rail && !prsTab && Boolean(this.searchInput), el => el.child(h_flex().id("workstream-search").h(28).mx(8).mb(4).gap(4).items_center()
        .child(Input.new(this.searchInput).id("workstream-search-input").flex_1().min_w(0).h(28).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_color(t.foreground))
        .when(Boolean(query), row => row.child(div().id("workstream-search-clear").px(4).cursor_pointer().tooltip("Clear search")
          .on_click((_event, cx) => { this.searchInput.set_value(""); cx.notify(); }).child("×")))))
      .when(Boolean(filter), el => el.child(h_flex().id("prs-filter").h(28).mx(8).mb(4).px(8).gap(6).flex_none().items_center().rounded(6)
        .bg(t.raised).text_size(12).text_color(t.muted)
        .child(div().flex_1().min_w(0).truncate().child(`PRs for ${filter?.space ? ss.find(space => space.id === filter.space)?.name : filter?.workstream ? orderedGroups.flatMap(group => orders.get(group)).find(entry => workstreamKey(entry.item) === filter.workstream)?.item.name : filter?.project}`))
        .child(div().id("prs-filter-clear").flex_none().cursor_pointer().text_color(t.dim).hover(s => s.text_color(t.foreground)).tooltip("Show every PR")
          .on_click((_event, cx) => { setShared("workstreams.prsFilter", null); cx?.notify(); }).child("✕ Show all"))))
      .child(v_flex().id("workstream-list").flex_1().min_h(0).px(rail ? 0 : 8).pb(14).overflow_y_scrollbar().mode("always").children(rows))
      // Herdr puts the rail's expand button in its agents list, which this sidebar replaces.
      .when(rail, el => el.child(h_flex().h(28).flex_none().items_center().justify_center()
        .child(div().id("rail-expand").cursor_pointer().text_color(t.dim).hover(s => s.text_color(t.foreground)).tooltip("Expand sidebar")
          .on_click(() => toggleSidebar()).child("»"))))
      .when(this.drag?.moving && this.drag.position, el => el.child(
        h_flex().id("drag-preview").absolute()
          .left((this.drag.position.x - this.drag.offset.x) / zoom).top((this.drag.position.y - this.drag.offset.y) / zoom)
          .w(this.drag.bounds ? this.drag.bounds.width / zoom : 100).h(this.drag.bounds ? this.drag.bounds.height / zoom : 28)
          .px(8).items_center().rounded(8)
          .bg(t.raised).border_1().border_color(t.accent).opacity(0.92).text_color(t.foreground)
          .child(div().flex_1().min_w(0).truncate().child(this.drag.label))));
  }

}
