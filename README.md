# Workstreams for Herdr

One sidebar in the [Herdr app](https://herdr.dev) for everything in flight: projects, their workstreams, the agents working in each, and, in its own tab, each workstream's pull requests. It shows what's waiting on you, and one click takes you there.

![The sidebar with status filter chips, a folder rollup, checked, needs-you and working agents, and an offline workstream on a remote machine](docs/sidebar.svg)

*Mockups with made-up projects, in the [Herdr pink](https://github.com/LieseOnLife/herdr-themes) theme.*

## What's in the sidebar

- **Projects** are the big pink headers. A project can be a space of its own (Website) or just a header over its workstreams.
- **Workstreams** nest under a project by name: `Website: Checkout redesign`, deeper with another `: `. A workstream can be a folder without tabs, including a missing level in the name. One with nothing nested under it starts folded to its title (and its agent, if it has only one); click it to open it.
- **Tasks** are loose spaces with no project, each its own top-level row (Rituals, Dentist forms).
- **Space marks:** a space whose name starts with an emoji (`🧪 Search bugs`) shows the emoji as its mark, like Herdr's own spaces list, and in the rail in place of its number. With Settings › Look › Space marks set to **Letter**, a space without an emoji gets a colored letter square instead.
- **Agents** are the orchestrators in a space, each with its status and a glance: one line from its last reply, or the question it's asking. A space's only agent shows as a small line, with its status on the space row. Subagents stay hidden; plain shells show without a status.
- **Ticket chips** sit under a workstream's agents: the Jira ticket in the note's `link` (and any Jira URL in `herdr_links`) with its status, and `📋 5/12` for the note's OpenSpec change, counting the checkboxes in its `tasks.md`. Click one to open the ticket or the file.

A workstream stays in the sidebar until you explicitly delete it, even after its last tab closes, its last child is deleted, or its machine goes offline. A workstream with no tabs can be folded or unfolded; right-click and choose **New tab** to open one there. An offline workstream shows `offline` until its machine is available again. Loose tasks without a project are not remembered. Moving a workstream to Tasks makes its space a loose task and forgets that workstream; its nested workstreams remain in their project. To move one without a space to Tasks, open a tab there first.
Renames made outside the sidebar are followed too.

Right-click a workstream or project and choose **Archive** to move it to the folded Archive group at the bottom of Projects. Archiving stops the work: it closes the tabs of everything it puts away (the workstream and those nested under it, or the whole project), and their programs end. When one of those tabs has an agent that isn't done or idle (working, needs you, or checked), Archive asks first, and asks again if a tab or busy agent turns up that it didn't show. If the row moved or gained or lost its space since its menu opened, Archive does nothing and says so; open the menu again. A workstream without a space of its own that shares its name with one in another project can't be archived until one is renamed, since the archive would hide both. Tabs on a machine that is offline or still loading stay open; to close them once the machine is back, unarchive the row and archive it again. An archived loose task has nothing left to show once its tabs close, so it disappears. Right-click an archived row and choose **Unarchive** to put it back; it reopens nothing, so use **New tab** to pick it up again. You can still delete it there. A workstream with at least one PR, all merged, and every agent done or idle shows **✅**: click it to archive that workstream and close its tabs.

**The PRs tab**, next to **Projects** at the top, is where pull requests live: each project, then each workstream, then one row per PR with its icon, stack position (`8.2`, or the PR number), title, and who it's waiting on (`you`, `review`, `CI`, `draft`, `approved`, `PR below`). A workstream's PRs are its stack, found from its branches and its linked note. Merged and closed PRs fold into a `✅ N` count after 24 working hours, then into the `🗄 N` archive after 96; click a count to see its PRs. Weekends don't count toward their age. Click a row to open the PR on GitHub; the **GitHub** button (or `⌘G`) opens the Herdr GitHub popup.

Click a project, workstream or No workstream header to fold it; a folded header still shows its open PRs and `✍️ N` for the ones waiting on you. The PRs tab folds on its own, apart from Projects. Right-click a header for its space's menu, which starts with **Go to project** (or workstream, or task). The sidebar remembers which tab you picked. The rail has no tabs and always shows Projects.

To see one workstream's PRs, right-click it (or its project) in Projects and choose **See PRs**. The PRs tab opens showing only that workstream and what's nested under it, or the whole project, under a **PRs for …** bar; **✕ Show all**, or clicking the **PRs** tab, shows everything again.

**No workstream** at the bottom of the PRs tab is an inbox for your open PRs that aren't on a workstream or project yet. Right-click a row to file it; PRs not updated in more than 14 days sit in that repo's archive instead.

Each agent shows one status. A workstream with no tabs shows the most urgent status under it; a folded workstream with tabs also includes its descendants. An unfolded workstream with tabs shows its own agents' most urgent status. Project headers roll up their workstreams. Most urgent first:

| Status | Means |
|---|---|
| ● needs you now | urgent: its glance starts with `🚨` or `❗`, or says `needs you now` |
| ● needs you | waiting on you: an open question, or asks in its last reply |
| ● checked | you've looked at the ask, but haven't answered it |
| ● done | finished while you weren't looking |
| ● working | busy |
| ● idle | finished, and you've seen it |

| PR icon | Means (the first that applies wins) |
|---|---|
| ✅ | merged |
| × | closed |
| ✍️ | unanswered review comments: waiting on you |
| ✏️ | draft |
| ✍️ | changes requested: waiting on you |
| 🔴 | a check failed |
| 👀 | waiting on review |
| ✓ | approved |
| ⛓ | waiting on the PR below |
| · | open, with no review decision or no details fetched |

The Dock badge counts the agents that need you (now or otherwise), but not checked asks, plus the PRs waiting on you. Narrower than 160 px, the sidebar becomes a rail of space numbers and status dots.

## Filter by status

In Projects, click the status chips under the tabs to show matching workstreams; select several to combine them, or **All** to clear the filter. Scroll the chip row sideways if it doesn't fit. **Needs you** includes urgent asks. Counts are online agents, not workstreams. Ancestors stay visible but dim when they don't match; folded rows can match their rollup. In a matching workstream, other agents and shells hide; click **N more** to show them. Offline workstreams don't match. The selection is remembered, including in the rail, and doesn't affect the PRs tab or `herdr-workstreams ls`.

Click **🎻** to show spaces with a live terminal labelled `workstreams.role=orchestrator`, plus their parent rows. The count is terminals in online, unarchived spaces, not tab names. This filter is remembered and combines with status, machine and search filters; with a status selected, the labelled orchestrator must have that status. Click **🎻** again to turn it off.

The search box below the chips filters workstreams by name as you type. It combines with the selected statuses and shows matching rows' ancestors dimmed. Click **×** or press Escape to clear it. Search is not remembered between sessions and doesn't take keyboard focus until clicked.

## Machines

Remote workstreams, tasks, agents and shells show their machine in a muted pill; laptop rows have no pill. Offline workstreams keep their machine tag. On the narrow rail, hover a row to see its machine instead.

When workstreams span more than one machine, the chips below the status filters show workstream counts for **Laptop** and each remote machine. Counts include offline workstreams but exclude archived ones. An inferred folder doesn't count toward a machine until it has had its own space. Select one or more, or **All** to clear the selection. The selection is remembered and combines with status and search; matching rows keep their ancestors dimmed. The PRs tab and `herdr-workstreams ls` remain unfiltered, and `ls` text marks remote workstreams with their machine in brackets.

## Knowing when an agent needs you

Herdr only marks an agent as waiting while a question form is open. Agents that ask in the text of a reply look done. So the sidebar also shows **needs you** when an agent's glance:

- starts with `❓`: its last reply ended on a question or listed asks for you, e.g. `❓ Should guest checkout keep the old flow?` or `❓ 2 asks: …`
- starts with `🅿️`, or contains `needs you: N` where N is above 0, e.g. `🅿️ parked: pr3 waits on 1Password · needs you: 2`

Focusing an agent's pane in the active Herdr window marks its current ask **checked**. A new glance or agent turn makes it **needs you** again. Right-click an agent, terminal, workstream or project and choose **Mark done** to mark the current ask or completion idle until its next glance or turn; on a workstream or project it applies to eligible agents under it. The glance comes from small [publishers](publishers/README.md) for OMP, pi, Claude Code and Codex. Other agents show Herdr's own status.

A glance that starts with `🚨` or `❗`, or says `needs you now` (e.g. `🚨 urgent: prod creds expire in 10 min`), is **needs you now**: red, above needs you in every rollup, and it posts its own toast once per line, which opens the agent when clicked.

## Telling an agent its PR needs it

When one of your open PRs gets a newly failed check, more unanswered review threads, or a changes-requested review, the sidebar types a note into the agent working on that PR's branch (the same repository-and-branch match as **Jump to agent**):

```text
Workstreams: org/repo#42 (https://github.com/org/repo/pull/42) needs attention: check "lint" failed. Please take a look.
```

It only types into an agent that's done or idle: never into a running turn, and never over a question it asked you (needs you). Each problem is sent once, remembered across restarts; a check that passes and fails again is news again. At most three notes an hour per PR. A toast says who heard. Set `"nudgeAgents": false` to turn it off.

## Asking the sidebar from an agent

The sidebar writes what it shows to `${HERDR_APP_HOME:-~/.config/herdr-app}/workstreams-state.json`, and `herdr-workstreams` reads it, so an agent can see where it sits without being told:

```sh
herdr-workstreams                         # this terminal's workstream and siblings
herdr-workstreams ls --json               # every workstream by project
herdr-workstreams needs                   # agents and PRs waiting on you
herdr-workstreams notifications --unread --limit 20
herdr-workstreams tidy                    # suggestions only; never deletes anything
herdr-workstreams rename 'Website: Old' 'Website: New' --project 'Website'
herdr-workstreams move 'Website: New' --project 'Another project'
herdr-workstreams new 'Website: Search' --machine ws --folder /home/bits/dd/site
herdr-workstreams mark-done 'Website: Search' --machine ws
herdr-workstreams open 'Website: Search' --machine ws
herdr-workstreams delete 'Website: Search' --machine ws
herdr-workstreams delete-project 'Website'
herdr-workstreams help rename
```

It finds the terminal from `$HC_TERMINAL_ID`, which Herdr sets in every terminal it starts; `--terminal t7` selects another. Subagents aren't in the sidebar, so they get an error that says to ask their parent. Read commands use the sidebar's last render, which goes stale while the Herdr window is hidden; `--file` selects another snapshot. All commands accept `--json`. `needs` includes checked agents and PRs waiting on you; `notifications` does not mark entries read.

Named workstream commands select the local machine by default; use `--machine` to select another. Rename cascades through descendants and updates linked notes; `--project` moves the subtree as well. Move changes the subtree's project without changing its names. New refuses an existing name, starts in the local home or Herdr's default remote folder unless `--folder` is given, and keeps focus where it is unless `--focus` is given. Mark done covers eligible agents in the selected workstream and its descendants. Open selects its first tab.

`tidy` suggests explicit delete commands for spaceless workstreams with only closed PRs, rows without a space for at least 14 days, ghost rows, and empty projects. It never deletes. The 14-day clock starts when the sidebar observes the space close, including the first observation after this update. A workstream isn't suggested if deleting it would affect a live, offline, or archived row, including descendants on other machines. Read results use the last sidebar snapshot, so inspect each suggestion before running it.

`delete` closes tabs and forgets the selected workstream and everything shown under it, across machines. `delete-project` deletes every workstream in the named project, closes their tabs, and unlinks the project and deleted workstreams from their notes without deleting the notes. Both return a JSON result; an unknown workstream or project is an error. If any affected machine is offline, deletion is refused until it returns, unless it has no remembered spaces to close. Mutating commands require Herdr running with the workstreams mod loaded. These commands are for Saje and orchestrator agents; swarm leads delete only when she asks, and subagents ask their lead.

For zsh completion, add the clone's `completions` directory to `fpath` **before** `compinit` in `~/.zshrc` (replace the path with your clone):

```zsh
fpath=(~/repos/herdr-workstreams/completions $fpath)
autoload -Uz compinit && compinit
```

Completion reads workstream and project names from `herdr-workstreams ls --json`.

## Reorder and nest

![Dragging a project onto the top edge of another, and a workstream onto the middle of one](docs/drag.svg)

Drag a row: a copy follows the pointer and the original dims. Drop a project or workstream on a row's top or bottom edge to reorder; a pink line shows where it lands, and a project moves with all its workstreams. Drop a space on the middle of another space to nest under it, renamed to match (`Website: Search bugs` becomes `Website: Checkout redesign: Search bugs`). Drag an agent or shell onto another row to move or reorder it (see [Move windows](#move-windows)). The sidebar keeps Herdr's space and tab order, so reordering sticks, and `workstreams.next` / `workstreams.prev` step through spaces as listed.

## Menus

![A workstream's right-click menu, the + New menu, an agent's menu, and a PR's menu](docs/menus.svg)

Every workstream has a right-click menu, split into groups by thin lines: see its PRs or open its note (and its project's); mark eligible agents done, open a new tab or start a workstream under it; rename, move to a project, or link, change or unlink its note; archive it or close its own tabs; and, alone at the bottom, **Delete workstream…**. Close leaves nested workstreams alone. Delete asks for confirmation and also deletes workstreams nested under it and closes their tabs; the dialog counts descendants and tabs per machine. A project header's menu runs in the same order: its PRs and note, mark done and a new workstream, linking a note, archive, then **Delete project…**. Deleting a project closes its workstreams' tabs and unlinks their notes and the project note; the notes stay. An agent or shell row's menu moves it to another workstream. An agent's menu, in the sidebar or on its pane, also has **Copy Herdr link**, which copies a Markdown link such as `[Review #415 (ws/t19)](herdr://agent/ws/t19)`; paste it to another agent so it can point you back there. **+ New** makes a project, a workstream, or a task. A PR row's menu jumps to the agent working on it or starts one, or opens it on GitHub; below the line it moves the PR to another workstream or project.

Pickers, prompts and confirmations have **Cancel**; Escape closes them too. A running move can be canceled until it has gone too far, after which it finishes.

![Delete confirmation counting workstreams and tabs on each machine, and a move too far along to cancel](docs/dialogs.svg)

## Notifications

The **Notifications** button beside Files and Changes keeps your last 1000 notifications. It shows the unread count in the needs-you color; opening it marks the visible rows read. Scroll to see older notifications, click one to jump to its source, or use **Mark all read**. Notifications for agents include their name, last glance and workstream, captured when the toast arrived. Hover over a glance to read it in full. Toasts stay visible for 10 seconds longer than Herdr's usual or requested timeout. Right-click a toast to close it without removing it from the list. Identical titles and bodies received within five seconds are combined.

PR notifications report new unanswered review threads, failing checks, approvals and merges. The first observation of each PR is silent; the sidebar remembers what it has seen across restarts. Click a notification to open its workstream.

Use **All / Unread** to filter the list; read notifications stay visible until you change filters, reopen the panel, or a new notification arrives.

History and read state live in Herdr's persisted shared state: it is the documented state available to all mods, updates the badge and panel live, and survives restarts without coordinating separate file writes.

## Install

```sh
./install.sh
herdr-app check ~/.config/herdr-app/mods/workstreams
herdr-app check ~/.config/herdr-app/mods/workstreams-menu
herdr-app check ~/.config/herdr-app/mods/workstreams-tabs
herdr-app check ~/.config/herdr-app/mods/workstreams-pane
herdr-app check ~/.config/herdr-app/mods/workstreams-toast
herdr-app check ~/.config/herdr-app/mods/workstreams-notifications
herdr-app check ~/.config/herdr-app/mods/agent-link
```

The installer copies the seven mods into `${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods` and links `herdr-workstreams` into `${HERDR_WORKSTREAMS_BIN:-$HOME/.local/bin}`. Herdr loads a symlinked folder, but did not live-reload changes in its target on macOS. Rerun the installer to update the managed copies; it refuses to replace a different existing folder or link, and leaves any other `herdr-workstreams` alone. The installer does not modify layouts or key bindings.

Run `./install.sh --publishers` to also link the optional agent glance publishers, or add `--dry-run` to preview without writing. An identical existing copy becomes a link; different files and links are left alone. See [publisher setup](publishers/README.md) for each agent and its hook settings.

To use them, clone Herdr's `main` layout (0.1.19 or later) and make these edits:
- replace the `spaces` and `agents` blocks in `sidebar-lists` with one block whose content is `{ "mod": "workstreams" }`
- use `{ "mod": "workstreams-tabs" }` for the `tabs` block and `{ "mod": "workstreams-pane" }` for the pane header
- set the root's `"terminal_menu": "workstreams-menu"` for the terminal right-click action
- add `agent-link` to the root `link_handlers` array to Cmd-click Markdown-rendered links such as `[agent (ws/t19)](herdr://agent/ws/t19)`; bare terminals refer to the source terminal's machine
- drop the `helpers` option, which only affects Herdr's own agents list
- add `{ "id": "notifications", "type": "block", "content": { "mod": "workstreams-notifications", "props": { "bare": true } } }` to the `panel-body` stack's `children` alongside Files and Changes
- set the layout root's `"toast": "workstreams-toast"` to record Herdr's and mods' notifications

A sidebar around 268–300 px wide works well.

`workstreams-tabs` is a clone of Herdr's `sheet-tabs` (0.1.21), and `workstreams-pane` is a clone of `sheet-pane` (0.1.19). Both give an agent that needs you, by the sidebar's rule, the same mark Herdr gives an agent with an open question: the pink tab dot and the **Needs you** pill; an urgent one gets a red **Needs you now** pill. The tab bar also drops an agent title's all-caps tag (`HERDR: `), as the sidebar does, since the space already says it. Clones don't get Herdr's updates, so re-clone them when `sheet-tabs` or `sheet-pane` changes.

When tabs overflow, the counts at either end include partly hidden tabs. Click a count to open its picker, then choose a tab to jump to it. The picker shows available icons and status marks; use the arrow keys and Enter to choose, or Escape to close it.

After an agent link jumps you somewhere, a back arrow appears at the left of the tab bar. Click it (or pick **Back to where an agent link jumped from** in the command palette) to return to the space, tab and pane you were on; each click undoes one more jump, up to the last 20, and the arrow goes away when there is nothing left. If that pane moved, Back follows it; if it or its tab was closed, a toast says so. `agent-link` records each jump in the shared value `agent-link.back`, so Back needs both mods installed.

![Tab bar with hidden-tab counts and a picker listing tab icons and statuses](docs/tabs.svg)

## Move windows

Drag an agent or shell onto a workstream or the middle of one of its agent or shell rows to move it there, or onto a project header to pick a workstream in that project. Drop on the top or bottom edge of an agent or shell to put its tab before or after that row's tab. If a tab has several panes, use the top edge of its first row or the bottom edge of its last. In the same tab, an edge drop can swap adjacent panes; other pane drops leave them in place. A move to another workstream asks for confirmation and puts the new tab at the chosen edge. You can also right-click a row or a terminal and choose **Move to workstream…**. The picker groups existing workstreams like the sidebar and can create a new one. Shell panes appear alongside orchestrators so they can be moved too; subagents remain hidden.

The terminal keeps running and opens in a new tab named after its pane. Moves stay on the same machine. Choose **Move** to return to the previous space and focus, or **Move & go there** to follow the terminal. You can cancel a queued or not-yet-started move; once the move changes a space or parks the terminal, it must finish. Moving the last pane in the last tab closes its source space, so the dialog asks before doing so; the remembered workstream stays in the sidebar.

If a move fails after the terminal leaves its pane, the sidebar returns it to its source, recreating the source workstream if it closed. If recovery also fails, the error includes a command for keeping the still-running terminal again.

The terminal menu reproduces Herdr's shipped menu, including terminals without tab panes, and adds **Move to workstream…** and, when an agent has an ask or completion to clear, **Mark done**. When upgrading Herdr, compare it with the shipped `mods/menu` for new or changed items.

## Registry

Notes opt in with flat `herdr_spaces`, `herdr_prefix`, `herdr_openspec`, or `herdr_links` properties. Discovery reads notes containing `herdr_spaces` or `herdr_prefix`. For example, on a task note:

```yaml
---
type: "[[🎞️ Task]]"
project: "[[🎱 CAVM Account Pooling]]"
link: "https://datadoghq.atlassian.net/browse/CLOUDA-6188"
herdr_spaces:
  - "Pooling: fallback"
herdr_openspec: dd-source/openspec/changes/cavm-pool-fallback-policy
herdr_links:
  - https://github.com/ddoghq/dd-source/pull/193331
---
```

`herdr_spaces` accepts a text value or a list of exact Herdr space names; `herdr_links` accepts a list. Lists may use either YAML `-` entries or inline `[a, b]` form. `project` is a wiki link to the project note; aliases after `|` do not change the target. A `type: project-index` note groups its own spaces under its filename and may claim a name prefix:

```yaml
---
type: project-index
herdr_prefix: "Pooling"
herdr_spaces:
  - "Pooling: fallback"
  - "Pooling: another workstream"
---
```

A space without its own matching note named `Pooling: something` then joins that project. A project-index note also implicitly claims its filename, so `CAVM Account Pooling: something` groups under `🎱 CAVM Account Pooling` without editing the note. Grouping ignores a leading emoji and keeps one on the project header, preferring the project note's emoji. Explicit prefixes take precedence and are used exactly as written in rename suggestions. Notes linking to that project join the same group. Unclaimed `X: y` names group under `X`; other unmatched spaces are tasks, each its own top-level row. `herdr_openspec` and the existing Jira `link` are retained as registry metadata. GitHub pull request URLs in `herdr_links` are included even if the branch is not checked out.

**+ New** names a space directly: `FAFO: herdr-mods` creates the FAFO group, while a plain name is a task. Right-click a project to prefill its prefix, or a workstream to rename, move, link, change or unlink its note, open its note, or close it. Creating a space never writes to a note. Moves are stored per space in Herdr, without changing notes, and override note- and name-based grouping. The note picker searches filenames and folder paths throughout the vault; linking is optional. Changing a linked note replaces its associations; unlinking asks for confirmation and removes the workstream from all linked notes. Linking or moving can suggest a rename, but only renames with confirmation. Note edits preserve unrelated frontmatter and body content and use stale-safe writes.

Right-click a PR row to jump to a matching top-level agent, start an OMP agent on the PR, move the PR to a workstream or project, reset its placement, or open it on GitHub. Matching uses both the repository and branch. A new agent starts in an existing worktree when available; otherwise it starts in the main checkout and is asked to create one. Project-level PRs start in a newly named workstream, and a PR pinned to the project moves to that workstream. Placement overrides affect only the selected PR, not its stack, and are removed when their workstream disappears or the PR has been merged for more than 30 days.

Bind `workstreams.new`, `workstreams.rename`, and `workstreams.link` in `keys.json` (e.g. `"cmd-shift-n": "workstreams.new"` under `global`) to create a workstream, rename the current space, or link it to a note.

`workstreams.next` and `workstreams.prev` step to the next or previous space in sidebar order, wrapping at the ends and skipping spaces in collapsed groups. Herdr's `space.next`/`space.prev` follow Herdr's own space order instead, so bind these in a `layout:<name>` section of the layout that shows this mod, e.g. `"layout:workstreams": { "cmd-alt-]": "workstreams.next", "cmd-alt-[": "workstreams.prev" }`; other layouts keep the built-in keys.

The mod watches the registry directories and also rescans them once a minute. Git is queried for each pane's current branch and GitHub origin, including SSH aliases resolved through that machine's SSH config. Per repository, the most recent 40 open and 30 merged PRs are cached for 90 seconds; only open PRs include review and check details. A transient GitHub 5xx is retried once. Linked PRs outside those results are fetched together per repository; merged and closed results stay cached for the session. Unresolved review threads whose last comment came from someone else mark a PR ✍️; the tooltip gives the count. The badge counts distinct PRs needing a response or changes plus orchestrators that need you. If the thread query fails, the last known thread counts remain in place.

The `herdr-glance` publishers for OMP, pi, Claude Code and Codex publish each orchestrator's glance as a live terminal label; the sidebar uses it without polling. If no glance label is present, it reads a published `omp.session` file when available, otherwise it accepts an on-screen `※ recap:` only when it is the last nonblank conversation line before the input box. Ambiguous or unavailable text is left blank rather than showing an old message, prompt, or tool output. Fallbacks refresh on status changes and at least every 30 seconds while visible.

## Props

`registryDirs` is an array of local directory paths, passed on the layout block's mod content. `~` and `~/` are expanded. By default it scans the whole `~/Obsidian/Tech-2` vault, excluding dot-folders such as `.obsidian` and `.trash`.

`vaultRoot` is the local Obsidian vault path (default `~/Obsidian/Tech-2`, with `~` expanded), and `vaultName` is its Obsidian name (default `Tech-2`). They are used when opening a note.

`gh_accounts` maps repository owners to `gh` usernames, case-insensitively. Defaults: `ddoghq` and `DataDog` use `saje-liese_ddog`; `LieseOnLife` uses `LieseOnLife`. Supply entries to override or extend these defaults; an empty value uses the active `gh` account. Unmapped owners also use the active account. The authenticated login is cached per account; tokens stay in subprocess environments, not files or command-line arguments.

`repoRoots` lists where a relative `herdr_openspec` path is looked up, in order (default `["~/dd", "~/repos", "~/go/src/github.com/DataDog", "~"]`). `nudgeAgents: false` stops PR notes to agents. `stateFile` moves the snapshot `herdr-workstreams` reads (pass the same path with its `--file`).

```json
{ "mod": "workstreams", "props": { "registryDirs": ["~/Obsidian/Projects", "~/Obsidian/Tasks"], "gh_accounts": { "my-org": "my-gh-user" } } }
```

`rg` is used to discover opted-in notes, with `grep` as a fallback. Git, `gh`, and the upstream `github` mod are needed for the corresponding PR features. Jira statuses come from `acli jira workitem view` (log in with `acli jira auth login`); without it the chip shows the key and the tooltip says why. `herdr-workstreams` needs Node.
