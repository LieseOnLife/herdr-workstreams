import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, checking, exec, hc, home, layout, panes, props, readTextFile, run, setAgentOrder, setBadge, setShared, shared, spaces, terminals, theme, watchFolder, window } from "herdr";
import { groupSpaces, parseNote } from "./registry.js";
import { githubRepo, linkedPulls, pullIcon, sshHost, stackFor } from "./pulls.js";

const REGISTRY_INTERVAL = 60000;
const GIT_INTERVAL = 60000;
const PR_INTERVAL = 90000;
const GLANCE_INTERVAL = 30000;
const RANK = { idle: 1, working: 2, done: 3, blocked: 4 };
const OPEN_FIELDS = "number,title,state,isDraft,headRefName,baseRefName,reviewDecision,statusCheckRollup,url,mergedAt";
const MERGED_FIELDS = "number,title,state,headRefName,baseRefName,url,mergedAt";
// Keep the token in this shell's environment, not in process arguments or a file.
// Both queries and their one 5xx retry reuse it.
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
open=$(query open 40 "$open_fields") || { open='[]'; failed=1; }
merged=$(query merged 30 "$merged_fields") || { merged='[]'; failed=1; }
printf '[%s,%s]\n' "$open" "$merged"
exit "$failed"
`;
const DEFAULT_GH_ACCOUNTS = { ddoghq: "saje-liese_ddog", DataDog: "saje-liese_ddog", LieseOnLife: "LieseOnLife" };
const keyFor = (machine, cwd) => JSON.stringify([machine ?? null, cwd]);
const repoKey = repo => repo.toLowerCase();

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// OMP draws its input and tools in the same screen as the answer. Only its explicit
// recap is unambiguous; do not mistake a prompt, footer, command or tool output for a message.
function glance(screen) {
  const lines = screen.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = lines[i].match(/^\s*※\s*recap:\s*(.+)$/i);
    if (match) return match[1].trim().slice(0, 140);
  }
  return "";
}

function statusOf(list) {
  return list.reduce((best, a) => (RANK[a.status] ?? 0) > (RANK[best] ?? 0) ? a.status : best, null);
}

export default class Workstreams extends View {
  init(_props, cx) {
    this.notes = [];
    this.places = {};
    this.paneBranches = new Map();
    this.placeVersions = new Map();
    this.repos = {};
    this.sshHosts = new Map();
    this.glances = {};
    this.jobs = [];
    this.pending = new Set();
    this.workers = 0;
    this.watchers = new Map();
    this.registryDue = 0;
    this.registryBusy = false;
    this.width = null;
    this.badge = null;
    this.wasVisible = Boolean(window()?.visible);
    this.ghAccounts = new Map(Object.entries(DEFAULT_GH_ACCOUNTS).map(([owner, user]) => [owner.toLowerCase(), user]));
    const accounts = props()?.gh_accounts;
    if (accounts && typeof accounts === "object" && !Array.isArray(accounts)) {
      for (const [owner, user] of Object.entries(accounts)) this.ghAccounts.set(owner.toLowerCase(), typeof user === "string" ? user : "");
    }
    const configured = props()?.registryDirs;
    this.dirs = (Array.isArray(configured) ? configured : [`${home()}/Obsidian/Tech-2/Datadog/Projects`, `${home()}/Obsidian/Tech-2/Datadog/Tasks`])
      .filter(path => typeof path === "string" && path.length)
      .map(path => path === "~" ? home() : path.startsWith("~/") ? home() + path.slice(1) : path);
    if (checking()) return;
    this.scanRegistry(cx);
    for (const dir of this.dirs) this.watch(dir, cx);
    cx.timer.every(500, cx => {
      const visible = Boolean(window()?.visible);
      if (visible && !this.wasVisible) cx.notify();
      this.wasVisible = visible;
      this.pump(cx);
      if (visible && this.registryDue && Date.now() >= this.registryDue) this.scanRegistry(cx);
    });
    cx.timer.every(REGISTRY_INTERVAL, cx => {
      if (window()?.visible) this.scanRegistry(cx);
    });
    cx.timer.every(GLANCE_INTERVAL, cx => { if (window()?.visible) cx.notify(); });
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
          this.registryDue = Date.now() + 500;
        }
      } catch {
        // The periodic scan still covers missing folders and unavailable watches.
        this.watchers.delete(dir);
      }
    });
  }

  async close() {
    for (const pending of this.watchers.values()) pending.cancel();
    this.watchers.clear();
  }

  scanRegistry(cx) {
    if (!this.dirs.length) { this.notes = []; this.registryDue = 0; return; }
    if (this.registryBusy) { this.registryDue = Date.now() + 500; return; }
    this.registryBusy = true;
    this.registryDue = 0;
    cx.spawn(async cx => {
      try {
        let result, nul = true;
        try { result = await exec("rg", ["-l", "-0", "-g", "*.md", "^herdr:", "--", ...this.dirs], { timeout: 30000 }); }
        catch { nul = false; result = await exec("grep", ["-rl", "-e", "^herdr:", "--", ...this.dirs], { timeout: 30000 }); }
        // A missing directory can make rg exit 2 even when other directories have matches.
        const paths = result.stdout.split(nul ? "\0" : "\n").filter(path => /\.md$/i.test(path)).sort();
        const notes = [], unique = [...new Set(paths)];
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(6, unique.length) }, async () => {
          while (next < unique.length) {
            const path = unique[next++];
            try {
              const note = parseNote(path, await readTextFile(path));
              if (note) notes.push({ path, note });
            } catch { /* A note may disappear while an editor saves it. */ }
          }
        }));
        notes.sort((a, b) => a.path.localeCompare(b.path));
        const nextNotes = notes.map(entry => entry.note);
        if (JSON.stringify(nextNotes) !== JSON.stringify(this.notes)) {
          this.notes = nextNotes;
          cx.notify();
        }
      } catch {
        // Keep the last good registry if the scanner cannot start or times out.
      }
      this.registryBusy = false;
    });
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
      const info = { at: Date.now(), repo: null, branch: null };
      try {
        const options = { cwd, on: machine, timeout: 15000 };
        const top = await exec("git", ["rev-parse", "--show-toplevel"], options);
        if (top.code === 0) {
          const root = top.stdout.replace(/\r?\n$/, "");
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
      return previous?.repo !== info.repo || previous?.branch !== info.branch;
    });
  }

  requestRepo(repo) {
    const key = repoKey(repo), now = Date.now();
    if (now - (this.repos[key]?.at ?? 0) < PR_INTERVAL) return;
    this.enqueue(`gh:${key}`, async () => {
      const previous = this.repos[key];
      const record = { at: Date.now(), pulls: previous?.pulls ?? [], error: null };
      try {
        const account = this.ghAccounts.get(repo.split("/")[0].toLowerCase()) || "";
        const result = await exec("sh", ["-c", FETCH_PULLS, "workstreams-gh", account, repo, OPEN_FIELDS, MERGED_FIELDS], { timeout: 60000 });
        if (result.code !== 0) record.error = (result.stderr || `gh exited ${result.code}`).trim().slice(0, 300);
        else {
          const lists = JSON.parse(result.stdout);
          record.pulls = [...lists[0], ...lists[1]];
        }
      } catch (error) { record.error = String(error.message ?? error).slice(0, 300); }
      this.repos[key] = record;
      return previous?.error !== record.error || JSON.stringify(previous?.pulls ?? []) !== JSON.stringify(record.pulls);
    });
  }

  requestGlance(agent) {
    let state = this.glances[agent.address];
    if (!state || state.status !== agent.status) state = this.glances[agent.address] = { status: agent.status, at: 0, line: state?.line ?? "" };
    if (Date.now() - state.at < GLANCE_INTERVAL) return;
    this.enqueue(`read:${agent.address}`, async () => {
      let line = "";
      try {
        const result = await hc(["read", "--lines", "0", agent.address]);
        if (result.code === 0) line = glance(result.stdout);
      } catch { /* An unavailable terminal just has no glance. */ }
      if (this.glances[agent.address] !== state) return true;
      const changed = state.line !== line;
      state.at = Date.now();
      state.line = line;
      return changed;
    });
  }

  status(t, state) {
    return div().flex_none().text_size(11).text_color(t[state] ?? t.dim).child(state ? `● ${state}` : "");
  }

  projectRow(group, folded, t) {
    return h_flex().id(group.tasks ? "project-tasks" : `project-name-${group.name}`).h(28).px(8).pt(4).flex_none().gap(5).items_center()
      .rounded(7).text_size(11).font_medium().text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
      .tooltip(`${folded ? "Expand" : "Collapse"} ${group.name}`)
      .on_click(() => {
        const current = shared("workstreams.collapsed");
        const keys = new Set(Array.isArray(current) ? current : []);
        const key = group.tasks ? "\u0000tasks" : group.name;
        keys.has(key) ? keys.delete(key) : keys.add(key);
        setShared("workstreams.collapsed", [...keys]);
      })
      .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none())
      .child(div().flex_1().min_w(0).truncate().child(group.name));
  }

  spaceRow(item, members, t) {
    const state = statusOf(members), space = item.space;
    return h_flex().id(`space-${space.id}`).h(30).pl(16).pr(8).gap(6).flex_none().items_center().rounded(8).cursor_pointer()
      .when(space.active, el => el.bg(t.selected)).when(!space.active, el => el.hover(s => s.bg(t.hover)))
      .on_click(() => run("space.select", { id: space.id }))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).tooltip(space.name).child(item.label))
      .child(this.status(t, state));
  }

  agentRow(agent, terminal, t) {
    const label = terminal?.name || agent.pane_name || agent.title || agent.program?.name || agent.address;
    const line = this.glances[agent.address]?.line;
    return v_flex().id(`agent-${agent.address}`).pl(28).pr(8).py(3).flex_none().rounded(8).cursor_pointer()
      .when(agent.focused, el => el.bg(t.selected)).when(!agent.focused, el => el.hover(s => s.bg(t.hover)))
      .on_click(() => run("agent.focus", { terminal: agent.address }))
      .child(h_flex().h(24).gap(6).items_center()
        .child(div().flex_1().min_w(0).truncate().tooltip(label).text_color(t.foreground).child(label))
        .child(this.status(t, agent.status)))
      .when(Boolean(line), el => el.child(div().pl(2).pb(2).min_w(0).truncate().text_size(11).text_color(t.dim).tooltip(line).child(line)));
  }

  pullRows(item, locations, t, visible) {
    const linked = linkedPulls(item.note);
    const repos = new Map();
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
    const rows = [];
    let error = null;
    for (const [key, info] of repos) {
      if (!checking() && (visible || !this.repos[key])) this.requestRepo(info.repo);
      const data = this.repos[key];
      const pulls = stackFor(data?.pulls ?? [], info.branches, info.links);
      if (pulls.length) rows.push(h_flex().id(`pulls-${item.space.id}-${key}`).pl(28).pr(8).pb(4).gap(4).flex_wrap().flex_none()
        .children(pulls.map(pr => div().id(`pull-${item.space.id}-${key}-${pr.number}`).px(5).py(2).rounded(5).flex_none()
          .text_size(10.5).text_color(t.muted).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip(`${info.repo} #${pr.number}: ${pr.title}`)
          .on_click(() => { if (/^https:\/\/github\.com\//i.test(pr.url ?? "")) exec("open", ["--", pr.url]).catch(() => {}); })
          .child(`#${pr.number} ${pullIcon(pr)}`))));
      if (data?.error && !error) error = data.error;
    }
    if (error) rows.push(div().pl(28).pr(8).pb(4).text_size(11).text_color(t.dim).truncate()
      .tooltip(error).child("GitHub PRs unavailable"));
    return rows;
  }

  render(cx) {
    const t = theme(), ss = spaces(), all = terminals(), ps = panes();
    const tabMachines = new Map(ss.flatMap(space => (space.tabs ?? []).map(tab => [tab.id, space.machine])));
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
    const orchestrators = agents().filter(agent => !terminalByAddress.get(agent.address)?.parent);
    const bySpace = new Map();
    for (const agent of orchestrators) {
      if (!bySpace.has(agent.space)) bySpace.set(agent.space, []);
      bySpace.get(agent.space).push(agent);
    }
    const blocked = orchestrators.filter(agent => agent.status === "blocked").length;
    const badge = blocked ? String(blocked) : "";
    if (!checking() && this.badge !== badge) { this.badge = badge; setBadge(badge); }
    const folded = new Set(Array.isArray(shared("workstreams.collapsed")) ? shared("workstreams.collapsed") : []);
    const groups = groupSpaces(ss, this.notes);
    const rail = (this.width ?? find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;
    const displayed = [];
    const rows = [];
    const visible = !checking() && window()?.visible;
    for (const group of groups) {
      const isFolded = folded.has(group.tasks ? "\u0000tasks" : group.name);
      if (!rail) rows.push(this.projectRow(group, isFolded, t));
      if (isFolded && !rail) continue;
      for (const item of group.items) {
        const members = bySpace.get(item.space.id) ?? [];
        if (rail) {
          const state = statusOf(members);
          rows.push(h_flex().justify_center().flex_none().child(h_flex().id(`space-${item.space.id}`).w(32).h(28).items_center().justify_center().rounded(6).cursor_pointer()
            .when(item.space.active, el => el.bg(t.selected)).when(!item.space.active, el => el.hover(s => s.bg(t.hover)))
            .tooltip(`${group.name} · ${item.space.name}${state ? ` · ${state}` : ""}`)
            .on_click(() => run("space.select", { id: item.space.id }))
            .child(div().text_color(t.muted).child(String(item.space.index)))
            .when(Boolean(state), el => el.child(div().text_color(t[state] ?? t.dim).text_size(10).child("●")))));
          for (const agent of members) {
            displayed.push(agent.address);
            const terminal = terminalByAddress.get(agent.address);
            const label = terminal?.name || agent.pane_name || agent.title || agent.program?.name || agent.address;
            rows.push(h_flex().justify_center().flex_none().child(h_flex().id(`agent-${agent.address}`).w(32).h(25).gap(2)
              .items_center().justify_center().rounded(6).cursor_pointer()
              .when(agent.focused, el => el.bg(t.selected)).when(!agent.focused, el => el.hover(s => s.bg(t.hover)))
              .tooltip(`${label} · ${agent.status}`).on_click(() => run("agent.focus", { terminal: agent.address }))
              .child(div().max_w(18).truncate().text_size(10).text_color(t.muted).child(label))
              .child(div().text_size(10).text_color(t[agent.status] ?? t.dim).child("●"))));
          }
          continue;
        }
        rows.push(this.spaceRow(item, members, t));
        for (const agent of members) {
          displayed.push(agent.address);
          if (visible) this.requestGlance(agent);
          rows.push(this.agentRow(agent, terminalByAddress.get(agent.address), t));
        }
        const tabs = new Set((item.space.tabs ?? []).map(tab => tab.id));
        const keys = new Set(ps.filter(pane => pane.terminal && pane.cwd && tabs.has(pane.tab)).map(pane => keyFor(item.space.machine, pane.cwd)));
        const locations = [];
        for (const key of keys) {
          const [machine, cwd] = JSON.parse(key);
          if (!checking() && (visible || !this.places[key])) this.requestPlace(machine, cwd);
          if (this.places[key]) locations.push(this.places[key]);
        }
        rows.push(...this.pullRows(item, locations, t, visible));
      }
    }
    if (!checking()) setAgentOrder(displayed);
    const button = (id, text, tip, action) => div().id(id).h(26).px(5).flex_none().flex().items_center().justify_center().rounded(6)
      .text_size(11).text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click(action).child(text);
    return v_flex().id("root").size_full().min_h(0).bg(t.chrome).text_size(13)
      .on_size_change((size, cx) => { this.width = size.width; if (rail !== (size.width < 160)) cx.notify(); })
      .child(h_flex().h(31).pl(rail ? 0 : 16).pr(rail ? 0 : 10).flex_none().items_center().gap(2)
        .when(!rail, el => el.child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child("Workstreams")))
        .when(rail, el => el.justify_center())
        .child(button("github", rail ? "P" : "PRs", "Open GitHub pull requests", () => run("mod.open", { name: "github" })))
        .child(button("new-space", "+", "New space", () => run("space.new", {}))))
      .child(v_flex().id("workstream-list").flex_1().min_h(0).px(rail ? 0 : 8).pb(14).overflow_y_scrollbar().mode("always").children(rows));
  }

}
