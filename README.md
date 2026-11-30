# Workstreams for Herdr

A clickable sidebar for projects, Herdr spaces, their orchestrators, and pull request stacks. It groups spaces using Obsidian frontmatter, shows agent status, and opens an agent, space, or pull request when clicked. Project headings collapse; the compact rail appears below 160 px. The PRs button opens the Herdr GitHub mod, and `+` starts a new space.

## Install

```sh
./install.sh
herdr-app check ~/.config/herdr-app/mods/workstreams
```

The installer copies the mod into `${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods`. Herdr loads a symlinked folder, but did not live-reload changes in its target on macOS. Rerun the installer to update the managed copy; it refuses to replace a different existing folder or link. Add `{ "mod": "workstreams" }` as the content of a block in a personal layout. A sidebar around 268–300 px wide works well; the mod does not modify layouts or key bindings.

## Registry

Only Markdown notes with a top-level `herdr:` key opt in. For example, on a task note:

```yaml
---
type: "[[🎞️ Task]]"
project: "[[🎱 CAVM Account Pooling]]"
link: "https://datadoghq.atlassian.net/browse/CLOUDA-6188"
herdr:
  space: "Pooling: fallback"
  openspec: dd-source/openspec/changes/cavm-pool-fallback-policy
  links:
    - https://github.com/ddoghq/dd-source/pull/193331
---
```

`space` may also be a YAML list of exact Herdr space names. `project` is a wiki link to the project note; aliases after `|` do not change the target. A `type: project-index` note groups its own spaces under its filename and may claim a name prefix:

```yaml
---
type: project-index
herdr:
  prefix: "Pooling"
  space:
    - "Pooling: fallback"
    - "Pooling: another workstream"
---
```

A space without its own matching note named `Pooling: something` then joins that project. Task notes linking to that project join the same group. Unclaimed `X: y` names group under `X`; other unmatched spaces appear under Tasks. `openspec` and the existing Jira `link` are retained as registry metadata. GitHub pull request URLs in `herdr.links` are also shown as chips, even if the branch is not checked out.

The mod watches the registry directories and also rescans them once a minute. Git is queried for each pane's current branch and GitHub origin, including SSH aliases resolved through that machine's SSH config. Per repository, the most recent 40 open and 30 merged PRs are cached for 90 seconds; only open PRs include review and check details. A transient GitHub 5xx is retried once. Explicitly linked PRs outside those results remain clickable without a status. Unresolved review threads whose last comment came from someone else mark a PR ✍️; the tooltip gives the count. The badge counts distinct PRs needing a response or changes plus blocked orchestrators. If the thread query fails, the last known thread counts remain in place.

For an OMP agent that reports its session file, glance text comes from the first line of its latest assistant text block after the last user message. Otherwise the mod falls back to an on-screen `※ recap:` only when it is the last nonblank conversation line before the input box. Ambiguous or unavailable text is left blank rather than showing an old message, prompt, or tool output. Glances refresh on status changes and at least every 30 seconds while visible.

## Props

`registryDirs` is an array of local directory paths, passed on the layout block's mod content. `~` and `~/` are expanded. The default is `~/Obsidian/Tech-2/Datadog/Projects` and `~/Obsidian/Tech-2/Datadog/Tasks`.

`gh_accounts` maps repository owners to `gh` usernames, case-insensitively. Defaults: `ddoghq` and `DataDog` use `saje-liese_ddog`; `LieseOnLife` uses `LieseOnLife`. Supply entries to override or extend these defaults; an empty value uses the active `gh` account. Unmapped owners also use the active account. The authenticated login is cached per account; tokens stay in subprocess environments, not files or command-line arguments.

```json
{ "mod": "workstreams", "props": { "registryDirs": ["~/Obsidian/Projects", "~/Obsidian/Tasks"], "gh_accounts": { "my-org": "my-gh-user" } } }
```

`rg` is used to discover opted-in notes, with `grep` as a fallback. Git, `gh`, and the upstream `github` mod are needed for the corresponding PR features.
