// Keep these two in sync with stripTitleTag and agentLink in mods/workstreams/registry.js.
const stripTitleTag = title => title.replace(/^((?:π|[^\p{L}\p{N}])*)\p{Lu}[\p{Lu}\p{N}_-]{1,15}:\s+(?=\S)/u, "$1");
const agentLink = (label, address) => `[${label.replace(/[\\[\]]/g, "\\$&")} (${address})](herdr://agent/${address})`;

// Herdr's shipped menu items, with workstreams terminal actions.
export function menuItems(p, git, all, allPanes, allAgents = [], acks = {}) {
  p = p ?? {};
  const tg = p.target ?? {};
  switch (p.tab) {
    case "pane": {
      const term = all.find(t => t.address === tg.terminal);
      const parent = term?.parent && all.find(t => t.address === term.parent);
      const toProgram = term?.labels?.["herdr.right-click"] === "program";
      const inTab = allPanes.some(pane => pane.pane === tg.pane);
      const agent = allAgents.find(item => item.address === tg.terminal);
      const glance = String(term?.labels?.["workstreams.glance"] ?? "").trim();
      const ack = agent && acks[agent.address];
      const current = agent && ack?.token === JSON.stringify([agent.since ?? null, glance]);
      const asking = /^(?:❓|🅿|🚨|❗)|needs you(?::\s*[1-9]| now)/iu.test(glance);
      const canMarkDone = agent && agent.status !== "working" && !(current && ack.kind === "done")
        && (agent.status === "blocked" || agent.status === "done" || (agent.status === "idle" && asking));
      return [
        ...(inTab ? [
          ["Rename", "pane.rename", { pane: tg.pane }],
          ["Split right", "pane.split", { direction: "right", pane: tg.pane }],
          ["Split down", "pane.split", { direction: "down", pane: tg.pane }],
          ["Zoom", "pane.zoom", { pane: tg.pane }],
        ] : []),
        ...(term ? [toProgram
          ? ["Use Herdr right-click menu", "terminal.right_click", { terminal: term.address, to: "menu" }]
          : ["Send right-clicks to pane", "terminal.right_click", { terminal: term.address, to: "program" }]] : []),
        ...(parent ? [[`Send back to ${parent.name || parent.address}`, "terminal.park", { terminal: term.address }]] : []),
        ...(canMarkDone ? [["Mark done", "workstreams.mark-done", { terminal: tg.terminal, token: JSON.stringify([agent.since ?? null, glance]) }]] : []),
        ...(agent ? [["Copy Herdr link", "workstreams.copy-link", {
          text: agentLink(stripTitleTag(term?.name || agent.pane_name || agent.title || agent.program?.name || agent.address), agent.address) }]] : []),
        ...(term?.state === "live" ? [["Move to workstream…", "workstreams.move-terminal", { terminal: term.address }]] : []),
        ...(inTab ? [["Close pane", "pane.close", { pane: tg.pane }]] : []),
      ];
    }
    case "tab": return [
      ["Rename", "tab.rename", { id: tg.id }],
      ["New tab", "tab.new", { space: tg.space }],
      ["Close", "tab.close", { id: tg.id }],
    ];
    case "space": return [
      ["Rename", "space.rename", { id: tg.id }],
      ...(git ? [["New worktree", "worktree", { space: tg.id, action: "new" }], ["Open worktree", "worktree", { space: tg.id, action: "open" }]] : []),
      ...(git === "linked" ? [["Remove worktree", "worktree", { space: tg.id, action: "remove" }]] : []),
      ["Close", "space.close", { id: tg.id }],
    ];
    default: return [
      ["New space", "space.new", {}],
      ["Keybinds", "app.help", {}],
      ["Theme: graphite", "app.theme", { name: "graphite" }],
      ["Theme: ink", "app.theme", { name: "ink" }],
      ["Theme: moss", "app.theme", { name: "moss" }],
      ["Theme: atom one dark", "app.theme", { name: "atom-one-dark" }],
    ];
  }
}
