import { focused, machines, panes, run, spaces, terminals } from "herdr";

// A pane-less terminal can be adopted, but only a pane can close its source space.
export function terminalSource(address, allPanes, allSpaces) {
  const pane = allPanes.find(item => item.terminal === address) ?? null;
  const space = pane && allSpaces.find(item => item.tabs.some(tab => tab.id === pane.tab));
  const tab = space?.tabs.find(item => item.id === pane.tab) ?? null;
  const machine = space?.machine ?? (address.includes("/") ? address.slice(0, address.indexOf("/")) : null);
  return { pane, space: space ?? null, tab, machine };
}

export function closesWorkstream(source) {
  return Boolean(source.pane && source.space?.tabs.length === 1 && source.tab?.panes === 1);
}

export function availableWorkstreams(items, source) {
  return items.filter(item => item.space.machine === source.machine && item.space.id !== source.space?.id);
}

async function until(cx, predicate, description) {
  for (let i = 0; i < 100; i++) {
    const value = predicate();
    if (value) return value;
    await cx.sleep(100);
  }
  throw new Error(`${description} timed out`);
}

// Keep/park are acknowledged asynchronously. Never keep until parking has applied:
// otherwise Herdr can see the old pane and ignore the keep request.
export async function moveTerminal(address, destination, goThere, confirmedClose, cx) {
  const terminal = terminals().find(item => item.address === address);
  if (!terminal || terminal.state !== "live") throw new Error("The terminal is no longer running");
  const source = terminalSource(address, panes(), spaces());
  if (!machines().some(item => item.name === source.machine && item.layout === "ready")) throw new Error("The terminal's machine is unavailable");
  let target = destination.space && spaces().find(item => item.id === destination.space.id);
  if (destination.space && (!target || target.machine !== source.machine || target.id === source.space?.id)) throw new Error("The destination is no longer available on the terminal's machine");
  if (!target && !destination.name) throw new Error("Choose a destination workstream");
  if (closesWorkstream(source) && confirmedClose !== source.space.id) throw new Error("The source workstream would close; choose the destination again to confirm");
  const previous = focused();
  const restoreFocus = () => {
    if (!goThere && previous && spaces().some(item => item.id === previous.space)) {
      run("space.select", { id: previous.space });
      if (spaces().some(item => item.id === previous.space && item.tabs.some(tab => tab.id === previous.tab))) run("tab.select", { id: previous.tab });
      if (previous.pane && panes().some(item => item.pane === previous.pane)) run("pane.focus", { pane: previous.pane });
    }
  };
  if (destination.name) {
    const before = new Set(spaces().map(item => item.id));
    run("space.new", { name: destination.name, machine: source.machine ?? "", focus: false });
    target = await until(cx, () => spaces().find(item => !before.has(item.id) && item.name === destination.name && item.machine === source.machine), "Creating the workstream");
  }
  const name = source.pane?.name || terminal.name || source.pane?.title || address;
  const currentSource = terminalSource(address, panes(), spaces());
  if (currentSource.pane?.pane !== source.pane?.pane || currentSource.space?.id !== source.space?.id) throw new Error("The terminal's source changed; choose the destination again");
  if (closesWorkstream(currentSource) && confirmedClose !== currentSource.space.id) throw new Error("The source workstream would close; choose the destination again to confirm");
  if (source.pane) {
    run("terminal.park", { terminal: address });
    await until(cx, () => !panes().some(item => item.terminal === address), "Parking the terminal");
  }
  // A destination can disappear while a remote park is pending. Reattach to the
  // original space when possible rather than leave a running terminal parked.
  if (!spaces().some(item => item.id === target?.id)) {
    if (source.space && spaces().some(item => item.id === source.space.id)) {
      try {
        run("space.select", { id: source.space.id });
        run("terminal.keep", { terminal: address, place: "tab" });
        const recovered = await until(cx, () => panes().find(item => item.terminal === address), "Restoring the terminal to its source");
        if (source.pane?.name) run("pane.rename", { pane: recovered.pane, name: source.pane.name });
        run("tab.rename", { id: recovered.tab, name });
      } finally { restoreFocus(); }
      throw new Error("The destination disappeared; the terminal was returned to its source workstream");
    }
    throw new Error("The destination disappeared; the terminal is still running but parked. Keep it again from Herdr.");
  }
  try {
    run("space.select", { id: target.id });
    run("terminal.keep", { terminal: address, place: "tab" });
    const moved = await until(cx, () => {
      const pane = panes().find(item => item.terminal === address);
      return pane && spaces().some(item => item.id === target.id && item.tabs.some(tab => tab.id === pane.tab)) && pane;
    }, "Keeping the terminal (it may still be parked and running)");
    if (source.pane?.name) run("pane.rename", { pane: moved.pane, name: source.pane.name });
    run("tab.rename", { id: moved.tab, name });
  } finally { restoreFocus(); }
}
