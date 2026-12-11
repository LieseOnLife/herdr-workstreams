// Where each agent link jumped from, newest last, in shared(BACK_KEY). The workstreams tab bar's
// Back button pops it (mods/workstreams-tabs/back.js reads the same key and entry shape).
export const BACK_KEY = "agent-link.back";
export const BACK_LIMIT = 20;

// `here` is focused() (or the click's source): ids stay as Herdr gives them, machine/ prefix included.
export function remember(history, here, target) {
  const list = Array.isArray(history) ? history : [];
  // A pane showing a sub-agent (terminal.show) is looking at `shown`, not its own terminal.
  if (!here?.space || !here.tab || (here.shown ?? here.terminal) === target || here.agent === target) return history;
  const entry = { space: here.space, tab: here.tab, pane: here.pane ?? null, terminal: here.terminal ?? null, shown: here.shown ?? null };
  const last = list.at(-1);
  if (last && Object.keys(entry).every(key => last[key] === entry[key])) return history;
  return [...list, entry].slice(-BACK_LIMIT);
}
