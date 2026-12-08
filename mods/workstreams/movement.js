import { focused, machines, notify, panes, run, setShared, shared, spaces, terminals } from "herdr";
import { groupSpaces, projectLabel } from "./registry.js";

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

const MOVE_QUEUE = "workstreams.terminalMoves", MOVE_STATUS = "workstreams.terminalMoveStatus";
const moveQueue = () => { const saved = shared(MOVE_QUEUE); return Array.isArray(saved) ? saved : []; };
export const terminalMoveStatus = id => shared(MOVE_STATUS)?.[id];
function setMoveStatus(id, status) {
  const next = { ...(shared(MOVE_STATUS) ?? {}) };
  if (status) next[id] = status;
  else delete next[id];
  setShared(MOVE_STATUS, next);
}

export function queueTerminalMove(request) {
  setMoveStatus(request.id, { phase: "queued" });
  setShared(MOVE_QUEUE, [...moveQueue(), request]);
}

export function cancelTerminalMove(id, detach = false) {
  const queue = moveQueue();
  if (queue.some(request => request.id === id)) {
    setShared(MOVE_QUEUE, queue.filter(request => request.id !== id));
    setMoveStatus(id, null);
    return "cancelled";
  }
  const status = terminalMoveStatus(id);
  if (status?.phase === "committed") {
    if (detach) setMoveStatus(id, { ...status, detached: true });
    return "finishing";
  }
  if (status?.phase === "running" || status?.phase === "cancelled") setMoveStatus(id, { ...status, phase: "cancelled" });
  else if (status) setMoveStatus(id, null);
  return "cancelled";
}

class MoveCancelled extends Error {}

function moveControl(id) {
  const check = () => {
    const status = terminalMoveStatus(id);
    if (!status || status.phase === "cancelled") throw new MoveCancelled();
  };
  return { check, commit() {
    check();
    const status = terminalMoveStatus(id);
    if (status.phase !== "committed") setMoveStatus(id, { ...status, phase: "committed" });
  } };
}

// Drain every queued request in order; one failure must not block later moves.
export async function drainTerminalMoves(cx, execute = moveTerminal) {
  for (;;) {
    const queue = moveQueue();
    if (!queue.length) return;
    const request = queue[0];
    setShared(MOVE_QUEUE, queue.slice(1));
    if (request.id && !terminalMoveStatus(request.id)) continue;
    if (request.id) setMoveStatus(request.id, { phase: "running" });
    let failure = null;
    try { await execute(request.terminal, request.destination, request.goThere, request.confirmedClose, cx, request.id ? moveControl(request.id) : null); }
    catch (error) {
      if (!(error instanceof MoveCancelled)) {
        failure = String(error?.message ?? error);
        notify({ title: "Terminal move failed", body: failure, level: "error" });
      }
    }
    if (request.id) {
      const status = terminalMoveStatus(request.id);
      if (!status || status.phase === "cancelled" || status.detached) setMoveStatus(request.id, null);
      else setMoveStatus(request.id, failure ? { phase: "failed", error: failure } : { phase: "done" });
    }
  }
}

async function until(cx, predicate, description, check = null) {
  for (let i = 0; i < 100; i++) {
    check?.();
    const value = predicate();
    if (value) return value;
    await cx.sleep(100);
  }
  check?.();
  throw new Error(`${description} timed out`);
}

// Keep/park are acknowledged asynchronously. Never keep until parking has applied:
// otherwise Herdr can see the old pane and ignore the keep request.
export async function moveTerminal(address, destination, goThere, confirmedClose, cx, control = null) {
  const liveTerminal = () => terminals().find(item => item.address === address && item.state === "live");
  const requireLive = () => {
    if (!liveTerminal()) throw new Error(`Terminal ${address} exited during the move`);
  };
  const terminal = liveTerminal();
  if (!terminal) throw new Error(`Terminal ${address} is no longer running`);
  const source = terminalSource(address, panes(), spaces());
  if (!machines().some(item => item.name === source.machine && item.layout === "ready")) throw new Error("The terminal's machine is unavailable");
  let target = destination.space && spaces().find(item => item.id === destination.space.id);
  if (destination.space && (!target || target.machine !== source.machine || target.id === source.space?.id)) throw new Error("The destination is no longer available on the terminal's machine");
  if (!target && !destination.name) throw new Error("Choose a destination workstream");
  if (closesWorkstream(source) && confirmedClose !== source.space.id) throw new Error("The source workstream would close; choose the destination again to confirm");
  const previous = focused();
  const restoreFocus = () => {
    if (!previous) return;
    if (spaces().some(item => item.id === previous.space)) {
      run("space.select", { id: previous.space });
      if (spaces().some(item => item.id === previous.space && item.tabs.some(tab => tab.id === previous.tab))) run("tab.select", { id: previous.tab });
    }
    if (previous.pane && panes().some(item => item.pane === previous.pane)) run("pane.focus", { pane: previous.pane });
    else if (!previous.pane && previous.terminal && terminals().some(item => item.address === previous.terminal && item.state === "live")) run("pane.focus", { terminal: previous.terminal });
  };
  if (destination.workstream) {
    const all = spaces(), saved = shared("workstreams.projects") ?? {}, overrides = { ...saved };
    let creating = null, conflict = false;
    // A just-created space may not yet have had its pending project applied by the sidebar.
    for (const [key, request] of Object.entries(shared("workstreams.pendingProjects") ?? {})) {
      if (!request || request.expires <= Date.now() || !Array.isArray(request.previous)) continue;
      const name = request.name ?? key, project = request.project ?? name;
      const matches = all.filter(space => space.name === name && (space.machine ?? null) === (request.machine ?? null) && !request.previous.includes(space.id));
      if (matches.length === 1) overrides[matches[0].id] = project;
      if (name === destination.name && (request.machine ?? null) === source.machine) {
        if (projectLabel(project) === projectLabel(destination.workstream.group)) creating = request;
        else conflict = true;
      }
    }
    const group = groupSpaces(all, destination.notes ?? [], overrides, shared("workstreams.promoted") ?? {})
      .find(item => projectLabel(item.name) === projectLabel(destination.workstream.group));
    target = group?.items.find(item => item.space.machine === source.machine && projectLabel(item.space.name) === projectLabel(destination.name))?.space;
    if (!target && conflict) throw new Error("A workstream with this name is being created in another project");
    if (!target && creating) target = await until(cx, () => spaces().find(item => item.name === destination.name && item.machine === source.machine && !creating.previous.includes(item.id)), "Creating the workstream", control?.check);
    if (target && target.id === source.space?.id) throw new Error("The destination is the terminal's current workstream");
  }
  if (destination.name && !target) {
    const before = new Set(spaces().map(item => item.id));
    const workstream = destination.workstream;
    const key = workstream?.group && workstream.group !== "Tasks" ? `\u0000terminal:${JSON.stringify([destination.name, source.machine, workstream.group])}` : null;
    if (key) {
      const pending = shared("workstreams.pendingProjects") ?? {};
      if (pending[key]?.expires > Date.now()) throw new Error("This workstream is already being created");
      setShared("workstreams.pendingProjects", { ...pending, [key]: { name: destination.name, project: workstream.group, machine: source.machine, previous: [...before], expires: Date.now() + 60000 } });
    }
    try {
      control?.commit();
      run("space.new", { name: destination.name, machine: source.machine ?? "", focus: false });
      target = await until(cx, () => spaces().find(item => !before.has(item.id) && item.name === destination.name && item.machine === source.machine), "Creating the workstream");
      if (key && shared("workstreams.pendingProjects")?.[key]) setShared("workstreams.projects", { ...(shared("workstreams.projects") ?? {}), [target.id]: workstream.group });
    } finally {
      if (key) {
        const pending = shared("workstreams.pendingProjects") ?? {};
        if (pending[key]) { const remaining = { ...pending }; delete remaining[key]; setShared("workstreams.pendingProjects", remaining); }
      }
    }
  }
  const name = source.pane?.name || terminal.name || source.pane?.title || address;
  const currentSource = terminalSource(address, panes(), spaces());
  if (currentSource.pane?.pane !== source.pane?.pane || currentSource.space?.id !== source.space?.id) throw new Error("The terminal's source changed; choose the destination again");
  if (closesWorkstream(currentSource) && confirmedClose !== currentSource.space.id) throw new Error("The source workstream would close; choose the destination again to confirm");

  const waitForPane = (spaceId, description) => until(cx, () => {
    requireLive();
    const pane = panes().find(item => item.terminal === address);
    return pane && spaces().some(item => item.id === spaceId && item.tabs.some(tab => tab.id === pane.tab)) && pane;
  }, description);
  const namePane = pane => {
    if (source.pane?.name) run("pane.rename", { pane: pane.pane, name: source.pane.name });
    run("tab.rename", { id: pane.tab, name });
  };
  let parkRequested = false, succeeded = false;
  try {
    if (source.pane) {
      control?.commit();
      parkRequested = true;
      run("terminal.park", { terminal: address });
      await until(cx, () => { requireLive(); return !panes().some(item => item.terminal === address); }, "Parking the terminal");
    }
    requireLive();
    if (!spaces().some(item => item.id === target.id)) throw new Error("The destination workstream disappeared");
    control?.commit();
    run("space.select", { id: target.id });
    run("terminal.keep", { terminal: address, place: "tab" });
    const moved = await waitForPane(target.id, "Keeping the terminal");
    namePane(moved);
    if (destination.tab && (destination.place === "before" || destination.place === "after")) {
      const tabs = spaces().find(item => item.id === target.id)?.tabs ?? [];
      const from = tabs.findIndex(tab => tab.id === moved.tab), over = tabs.findIndex(tab => tab.id === destination.tab);
      const index = over - Number(from < over) + Number(destination.place === "after") + 1;
      if (from >= 0 && over >= 0 && index !== from + 1) run("tab.move", { id: moved.tab, index });
    }
    if (goThere) {
      run("space.select", { id: target.id });
      run("tab.select", { id: moved.tab });
      run("pane.focus", { pane: moved.pane });
    }
    succeeded = true;
  } catch (error) {
    if (parkRequested && liveTerminal() && !panes().some(item => item.terminal === address)) {
      try {
        let recovery = spaces().find(item => item.id === source.space.id);
        if (!recovery) {
          const before = new Set(spaces().map(item => item.id));
          run("space.new", { name: source.space.name, machine: source.machine ?? "", focus: false });
          recovery = await until(cx, () => {
            requireLive();
            return spaces().find(item => !before.has(item.id) && item.name === source.space.name && item.machine === source.machine);
          }, "Creating the recovery workstream");
        }
        requireLive();
        // A delayed keep may have succeeded while the recovery space was created.
        if (!panes().some(item => item.terminal === address)) {
          run("space.select", { id: recovery.id });
          run("terminal.keep", { terminal: address, place: "tab" });
          namePane(await waitForPane(recovery.id, "Restoring the terminal"));
          throw new Error(`Terminal ${address} was returned to ${recovery.name} after the move failed: ${String(error?.message ?? error)}`);
        }
      } catch (recoveryError) {
        if (!liveTerminal() || panes().some(item => item.terminal === address)) throw recoveryError;
        const json = JSON.stringify({ terminal: address }).replace(/'/g, "'\\''");
        throw new Error(`Couldn't move terminal ${address}: ${String(error?.message ?? error)}. Recovery failed: ${String(recoveryError?.message ?? recoveryError)}. It is still running but parked; select a workstream and run: herdr-app do terminal.keep '${json}'`);
      }
    }
    throw error;
  } finally {
    if (!succeeded || !goThere) restoreFocus();
  }
}
