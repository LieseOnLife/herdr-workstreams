# Agent glance publishers

The sidebar reads the `workstreams.glance` label published by these optional agent integrations. They run in Herdr terminals, publish the root agent's last reply or open question, and leave subagents alone. Install Herdr's agent-state integrations separately with `herdr integration install <agent>`; these publishers add the glance text.

From this checkout, `./install.sh --publishers --dry-run` previews the links and mod installation; `./install.sh --publishers` installs them. The installer turns an identical old copy into a link but leaves any different file or link untouched. It links to this checkout, so keep it in place. Existing Claude and Codex hook settings are not modified.

| Agent | Publisher | Live path | Activate |
|---|---|---|---|
| OMP | `omp/herdr-glance.ts` | `~/.omp/agent/extensions/herdr-glance.ts` | Restart OMP. |
| pi | `pi/herdr-glance.ts` | `~/.pi/agent/extensions/herdr-glance.ts` | Run `/reload` or restart pi. |
| Claude Code | `claude/herdr-glance.js` | `~/.claude/hooks/herdr-glance.js` | Configure hooks below and restart Claude Code. |
| Codex | `codex/herdr-glance.js` | `~/.codex/hooks/herdr-glance.js` | Configure hooks below, restart Codex, and review them with `/hooks`. |

OMP and pi load the linked extensions from their extension directories. They need no extra hook settings. The hook scripts need Node and `hc` on PATH; set `HC_BIN` to use a different `hc`. OMP also publishes `omp.session` for the sidebar's fallback.

## Claude Code

Merge these entries into the existing `hooks` object in `~/.claude/settings.json` (append to existing event arrays; do not replace other hooks):

```json
{
  "PreToolUse": [{"matcher": "AskUserQuestion", "hooks": [{"type": "command", "command": "node \"$HOME/.claude/hooks/herdr-glance.js\"", "timeout": 10}]}],
  "PostToolUse": [{"matcher": "AskUserQuestion", "hooks": [{"type": "command", "command": "node \"$HOME/.claude/hooks/herdr-glance.js\"", "timeout": 10}]}],
  "PostToolUseFailure": [{"matcher": "AskUserQuestion", "hooks": [{"type": "command", "command": "node \"$HOME/.claude/hooks/herdr-glance.js\"", "timeout": 10}]}],
  "SessionStart": [{"hooks": [{"type": "command", "command": "node \"$HOME/.claude/hooks/herdr-glance.js\"", "timeout": 10}]}],
  "UserPromptSubmit": [{"hooks": [{"type": "command", "command": "node \"$HOME/.claude/hooks/herdr-glance.js\"", "timeout": 10}]}],
  "Stop": [{"hooks": [{"type": "command", "command": "node \"$HOME/.claude/hooks/herdr-glance.js\"", "timeout": 10}]}]
}
```

## Codex

Merge these entries into the existing `hooks` object in `~/.codex/hooks.json` (append to existing event arrays):

```json
{
  "PreToolUse": [{"matcher": "request_user_input", "hooks": [{"type": "command", "command": "node \"$HOME/.codex/hooks/herdr-glance.js\"", "timeout": 10}]}],
  "PostToolUse": [{"matcher": "request_user_input", "hooks": [{"type": "command", "command": "node \"$HOME/.codex/hooks/herdr-glance.js\"", "timeout": 10}]}],
  "SessionStart": [{"hooks": [{"type": "command", "command": "node \"$HOME/.codex/hooks/herdr-glance.js\"", "timeout": 10}]}],
  "UserPromptSubmit": [{"hooks": [{"type": "command", "command": "node \"$HOME/.codex/hooks/herdr-glance.js\"", "timeout": 10}]}],
  "Stop": [{"hooks": [{"type": "command", "command": "node \"$HOME/.codex/hooks/herdr-glance.js\"; printf '{}'", "timeout": 10}]}]
}
```

The [ai_config](https://github.com/LieseOnLife/ai_config) installers already configure these hook events and link to a clone at `~/repos/herdr-workstreams`.
