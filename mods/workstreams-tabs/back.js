import { notify, panes, run, setShared, shared, spaces, terminals } from "herdr";

// Where agent links jumped from, newest last: { space, tab, pane, terminal, shown }.
// The agent-link mod writes it; keep in sync with mods/agent-link/history.js.
export const BACK_KEY = "agent-link.back";

export function backHistory() {
  const history = shared(BACK_KEY);
  return Array.isArray(history) ? history : [];
}

// The commands that show `entry` again, or why they can't. A pane that moved is
// followed to where it is now; a closed pane falls back to its tab. Planned up front,
// not read back from focus: commands may apply only after the mod returns.
export function backPlan(entry, allSpaces, allPanes, allTerminals) {
  const spaceOf = tab => allSpaces.find(space => space.tabs.some(item => item.id === tab));
  const pane = (entry.pane && allPanes.find(item => item.pane === entry.pane))
    ?? (entry.pane && entry.terminal && allPanes.find(item => item.terminal === entry.terminal))
    ?? null;
  const tab = pane?.tab ?? entry.tab, space = spaceOf(tab);
  if (!space) return { error: "The tab you came from was closed, or its machine isn't connected." };
  const steps = [["space.select", { id: space.id }], ["tab.select", { id: tab }]];
  let note = null;
  if (pane) {
    steps.push(["pane.focus", { pane: pane.pane }]);
    if (pane.tab !== entry.tab) note = "The pane you came from moved; showing it where it is now.";
    // Put back what the pane showed: its own terminal (no replacement is a no-op) or the sub-agent it showed then.
    const shown = entry.shown && allTerminals.some(item => item.address === entry.shown && item.state === "live") ? entry.shown : null;
    if (pane.terminal) steps.push(["terminal.show", shown ? { terminal: shown, pane: pane.pane } : { pane: pane.pane }]);
    if (entry.shown && !shown) note = "The sub-agent that pane showed has ended; showing the pane's own terminal.";
  } else if (entry.pane) {
    note = "The pane you came from was closed; showing its tab.";
  }
  return { steps, note };
}

export function backLabel(entry, allSpaces) {
  const space = entry && allSpaces.find(item => item.tabs.some(tab => tab.id === entry.tab));
  return space ? `Back to ${space.name}` : "Back";
}

// Pops the newest jump and shows where it came from. Never throws (the palette loop
// would stop): problems become toasts.
export function goBack() {
  try {
    const history = backHistory(), entry = history.at(-1);
    if (!entry) {
      notify({ title: "Nothing to go back to", body: "Back returns to where you were before an agent link moved you.", level: "info" });
      return;
    }
    setShared(BACK_KEY, history.slice(0, -1));
    const plan = backPlan(entry, spaces(), panes(), terminals());
    if (plan.error) {
      notify({ title: "Can't go back", body: plan.error, level: "warning" });
      return;
    }
    for (const [name, args] of plan.steps) run(name, args);
    if (plan.note) notify({ title: "Back", body: plan.note, level: "info" });
  } catch (error) {
    notify({ title: "Can't go back", body: String(error?.message ?? error), level: "error" });
  }
}
