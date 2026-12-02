# Workstreams for Herdr

A clickable sidebar for projects, Herdr spaces, their orchestrators, and pull request stacks. It groups spaces using Obsidian frontmatter, shows agent status, and opens an agent, space, or pull request when clicked. Project headings collapse; the compact rail appears below 160 px. The PRs button opens the Herdr GitHub mod, and **+ New** offers a new project, workstream (in a project or under any space), or task.

## Install

```sh
./install.sh
herdr-app check ~/.config/herdr-app/mods/workstreams
herdr-app check ~/.config/herdr-app/mods/workstreams-menu
herdr-app check ~/.config/herdr-app/mods/workstreams-tabs
```

The installer copies the three mods into `${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods`. Herdr loads a symlinked folder, but did not live-reload changes in its target on macOS. Rerun the installer to update the managed copies; it refuses to replace a different existing folder or link. Add `{ "mod": "workstreams" }` as the content of a block in a personal layout, set the layout root's `"terminal_menu": "workstreams-menu"` for the terminal right-click action, and use `{ "mod": "workstreams-tabs" }` in place of `tabs` for the tab bar. A sidebar around 268–300 px wide works well; the installer does not modify layouts or key bindings.

`workstreams-tabs` is a clone of Herdr's `tabs` mod (0.1.18) whose only change is dropping an agent title's all-caps tag (`HERDR: `), as the sidebar does; the space already says it. Clones don't get Herdr's updates, so re-clone it when `tabs` changes.

## Move windows

Drag an agent or terminal row onto a workstream, or onto a project header to pick a workstream in that project. You can also right-click a row or a terminal and choose **Move to workstream…**. The picker groups existing workstreams like the sidebar and can create a new one. Shell panes appear alongside orchestrators so they can be moved too; subagents remain hidden.

The terminal keeps running and opens in a new tab named after its pane. Moves stay on the same machine. Choose **Move** to return to the previous space and focus, or **Move & go there** to follow the terminal. Moving the last pane in the last tab closes its source workstream, so the dialog asks before doing so. A source that closes cannot be restored as the shown space.

If a move fails after the terminal leaves its pane, the sidebar returns it to its source, recreating the source workstream if it closed. If recovery also fails, the error includes a command for keeping the still-running terminal again.

The terminal menu reproduces Herdr's shipped menu, including terminals without tab panes, and adds the move action. When upgrading Herdr, compare it with the shipped `mods/menu` for new or changed items.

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

A space without its own matching note named `Pooling: something` then joins that project. A project-index note also implicitly claims its filename, so `CAVM Account Pooling: something` groups under `🎱 CAVM Account Pooling` without editing the note. Grouping ignores a leading emoji and keeps one on the project header, preferring the project note's emoji. Explicit prefixes take precedence and are used exactly as written in rename suggestions. Notes linking to that project join the same group. Unclaimed `X: y` names group under `X`; other unmatched spaces appear under Tasks. `herdr_openspec` and the existing Jira `link` are retained as registry metadata. GitHub pull request URLs in `herdr_links` are also shown as chips, even if the branch is not checked out.

Use `+` to name a space directly: `FAFO: herdr-mods` creates the FAFO group, while a plain name goes under Tasks. Right-click a project to prefill its prefix, or a workstream to rename, move, link, change or unlink its note, open its note, or close it. Creating a space never writes to a note. Moves are stored per space in Herdr, without changing notes, and override note- and name-based grouping. The note picker searches filenames and folder paths throughout the vault; linking is optional. Changing a linked note replaces its associations; unlinking asks for confirmation and removes the workstream from all linked notes. Linking or moving can suggest a rename, but only renames with confirmation. Note edits preserve unrelated frontmatter and body content and use stale-safe writes.

Right-click a PR chip to jump to a matching top-level agent, start an OMP agent on the PR, move the PR to a workstream or project, reset its placement, or open it on GitHub. Matching uses both the repository and branch. A new agent starts in an existing worktree when available; otherwise it starts in the main checkout and is asked to create one. Project-level PRs start in a newly named workstream, and a PR pinned to the project moves to that workstream. Placement overrides affect only the selected PR, not its stack, and are removed when their workstream disappears or the PR has been merged for more than 30 days.

Bind `workstreams.new`, `workstreams.rename`, and `workstreams.link` in `keys.json` (e.g. `"cmd-shift-n": "workstreams.new"` under `global`) to create a workstream, rename the current space, or link it to a note.

`workstreams.next` and `workstreams.prev` step to the next or previous space in sidebar order, wrapping at the ends and skipping spaces in collapsed groups. Herdr's `space.next`/`space.prev` follow Herdr's own space order instead, so bind these in a `layout:<name>` section of the layout that shows this mod, e.g. `"layout:workstreams": { "cmd-alt-]": "workstreams.next", "cmd-alt-[": "workstreams.prev" }`; other layouts keep the built-in keys.

The mod watches the registry directories and also rescans them once a minute. Git is queried for each pane's current branch and GitHub origin, including SSH aliases resolved through that machine's SSH config. Per repository, the most recent 40 open and 30 merged PRs are cached for 90 seconds; only open PRs include review and check details. A transient GitHub 5xx is retried once. Explicitly linked PRs outside those results remain clickable without a status. Unresolved review threads whose last comment came from someone else mark a PR ✍️; the tooltip gives the count. The badge counts distinct PRs needing a response or changes plus blocked orchestrators. If the thread query fails, the last known thread counts remain in place.

OMP's `herdr-glance` extension publishes the latest assistant reply or open question as a live terminal label; the sidebar uses it without polling. If no glance label is present, it reads a published `omp.session` file when available, otherwise it accepts an on-screen `※ recap:` only when it is the last nonblank conversation line before the input box. Ambiguous or unavailable text is left blank rather than showing an old message, prompt, or tool output. Fallbacks refresh on status changes and at least every 30 seconds while visible.

## Props

`registryDirs` is an array of local directory paths, passed on the layout block's mod content. `~` and `~/` are expanded. By default it scans the whole `~/Obsidian/Tech-2` vault, excluding dot-folders such as `.obsidian` and `.trash`.

`vaultRoot` is the local Obsidian vault path (default `~/Obsidian/Tech-2`, with `~` expanded), and `vaultName` is its Obsidian name (default `Tech-2`). They are used when opening a note.

`gh_accounts` maps repository owners to `gh` usernames, case-insensitively. Defaults: `ddoghq` and `DataDog` use `saje-liese_ddog`; `LieseOnLife` uses `LieseOnLife`. Supply entries to override or extend these defaults; an empty value uses the active `gh` account. Unmapped owners also use the active account. The authenticated login is cached per account; tokens stay in subprocess environments, not files or command-line arguments.

```json
{ "mod": "workstreams", "props": { "registryDirs": ["~/Obsidian/Projects", "~/Obsidian/Tasks"], "gh_accounts": { "my-org": "my-gh-user" } } }
```

`rg` is used to discover opted-in notes, with `grep` as a fallback. Git, `gh`, and the upstream `github` mod are needed for the corresponding PR features.
