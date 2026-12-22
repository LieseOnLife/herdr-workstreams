import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { agents, closeOverlay, exec, home, machines, notify, openOverlay, panes, readTextFile, run, setShared, shared, spaces, terminals, theme, writeTextFile } from "herdr";
import { editPrefix, editSpaces, groupSpaces, knownKey, mainItem, parseNote, projectLabel, projectTarget, spaceTree, subtreeRenames, suggestedSpaceName, unlinkProjectNote, workstreamKey, workstreamName } from "./registry.js";
import { agentTask, mainWorktree, newWorkstreamName, pullKey, repoLocation, worktreeFor } from "./pr-agent.js";
import { availableWorkstreams, cancelTerminalMove, closesWorkstream, queueTerminalMove, terminalMoveStatus, terminalSource } from "./movement.js";
import { ackToken, effectiveStatus, markable } from "./glance.js";
import { linkedPulls } from "./pulls.js";

const OVERLAY = "workstreams.dialog";
const revision = () => setShared("workstreams.registryRevision", (Number(shared("workstreams.registryRevision")) || 0) + 1);
const message = error => String(error?.message ?? error);
const active = () => true;
const ensureActive = alive => { if (!alive()) throw new Error("Dialog dismissed"); };

export function markAgentsDone(addresses) {
  const targets = new Map(addresses.map(target => typeof target === "string" ? [target, null] : [target.address, target.token]));
  const terminalByAddress = new Map(terminals().map(terminal => [terminal.address, terminal]));
  const saved = shared("workstreams.acks") ?? {};
  let next = saved;
  for (const agent of agents()) {
    if (!targets.has(agent.address)) continue;
    const terminal = terminalByAddress.get(agent.address);
    if (targets.get(agent.address) !== null && targets.get(agent.address) !== ackToken(agent, terminal)) continue;
    if (!markable(effectiveStatus(agent, terminal, saved))) continue;
    if (next === saved) next = { ...saved };
    next[agent.address] = { kind: "done", token: ackToken(agent, terminal) };
  }
  if (next !== saved) setShared("workstreams.acks", next);
}
export const projectOverrides = () => {
  const stored = shared("workstreams.projects");
  return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
};

export const promotedProjects = () => {
  const stored = shared("workstreams.promoted");
  return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
};

export const knownWorkstreams = () => {
  const stored = shared("workstreams.known");
  return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
};
const linkedNames = (space, saved = knownWorkstreams()) => [space.name, ...(saved[knownKey(space.machine, space.name)]?.noteNames ?? [])];
// Before reusing a name, resolve another space's old note names to its current name.
// Note frontmatter stores names, so doing this in the same transaction keeps both links distinct.
const foreignNoteAliases = (targets, saved = knownWorkstreams()) => {
  const byName = new Map(), plan = [];
  for (const target of targets) {
    const key = target.name;
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(target);
  }
  for (const [key, record] of Object.entries(saved)) for (const alias of record?.noteNames ?? []) {
    const candidates = byName.get(alias);
    if (alias === record.name || !candidates?.some(target => target.id && record.spaceId ? target.id !== record.spaceId || (target.machine ?? null) !== (record.machine ?? null) : knownKey(target.machine, target.name) !== key)) continue;
    plan.push({ key, alias, name: record.name, spaceId: record.spaceId ?? null });
  }
  return plan;
};
const noteReplacements = (foreign, changes, owners = new Map()) => {
  const replacements = new Map();
  for (const entry of foreign) {
    if (!replacements.has(entry.alias)) replacements.set(entry.alias, []);
    const names = replacements.get(entry.alias);
    for (const name of owners.get(entry.key) ?? [entry.name]) if (!names.includes(name)) names.push(name);
  }
  for (const [name, next] of changes) if (!replacements.has(name)) replacements.set(name, next);
  return replacements;
};
const requireForeignNoteAliases = (targets, plan) => {
  if (JSON.stringify(foreignNoteAliases(targets)) !== JSON.stringify(plan)) throw new Error("Note associations changed; try again");
};
const clearForeignNoteAliases = plan => {
  if (!plan.length) return;
  const saved = knownWorkstreams(), next = { ...saved }, aliases = new Map();
  for (const entry of plan) {
    if (!aliases.has(entry.key)) aliases.set(entry.key, new Set());
    aliases.get(entry.key).add(entry.alias);
  }
  for (const [key, removed] of aliases) {
    const record = saved[key], noteNames = record.noteNames.filter(name => !removed.has(name));
    next[key] = { ...record };
    if (noteNames.length) next[key].noteNames = noteNames;
    else delete next[key].noteNames;
  }
  setShared("workstreams.known", next);
};

const clearLinkedNames = space => {
  const saved = knownWorkstreams(), key = knownKey(space.machine, space.name), record = saved[key];
  if (!record?.noteNames) return;
  const { noteNames: _, ...rest } = record;
  setShared("workstreams.known", { ...saved, [key]: rest });
};


export const archivedWorkstreams = () => {
  const stored = shared("workstreams.archived");
  return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
};
export const archivedProjectKey = name => knownKey("\u0000project", projectLabel(name));
export const archivedItemKey = (item, known = knownWorkstreams(), archived = archivedWorkstreams(), byId = null) => {
  const machine = item.space?.machine ?? item.machine ?? null, name = knownKey(machine, workstreamName(item)), id = item.space?.id;
  const owner = id && (byId ? byId.get(knownKey(machine, id)) : Object.values(known).find(record => record?.spaceId === id && (record.machine ?? null) === machine));
  const identity = owner ? knownKey(machine, owner.name) : name, record = owner ?? known[name];
  // A closed space's archive follows only its own record: a live space must own it, a spaceless row must share its project.
  // A spaceless row whose record still holds its closed space (its machine lists no spaces yet) keeps that space's archive.
  const sameProject = !record?.project || projectLabel(record.project) === projectLabel(item.group ?? "");
  const ownRecord = id ? owner : sameProject ? record : null;
  const live = id && `space:${id}`, remembered = ownRecord?.archiveId && `space:${ownRecord.archiveId}`, stale = !id && sameProject && record?.spaceId && `space:${record.spaceId}`;
  return (live && archived[live] && live) || (remembered && archived[remembered] && remembered) || (stale && archived[stale] && stale) || (archived[identity] && identity) || live || identity;
};

export function setArchived(key, archive, taskMachine = undefined) {
  const saved = archivedWorkstreams(), next = { ...saved };
  if (archive) next[key] = taskMachine === undefined ? true : { task: true, machine: taskMachine }; else delete next[key];
  setShared("workstreams.archived", next);
}

// What archiving would close, read now: the row's subtree, or the whole project when the archive is the project's.
// Only spaces open on a ready machine; the rest stay open. `groupName` is the row's group when its menu opened.
// Null when the row is no longer what the menu showed (it moved, or gained or lost its space): then nothing is archived.
export function archiveScope(key, space, project, groupName, notes = []) {
  const groups = groupSpaces(spaces(), notes, projectOverrides(), promotedProjects(), knownWorkstreams(), taskRoots());
  let nodes;
  if (project && key === archivedProjectKey(project.name)) {
    const group = groups.find(item => !item.tasks && projectLabel(item.name) === projectLabel(project.name));
    nodes = group ? spaceTree(group) : [];
  } else {
    const group = groupName && groups.find(item => projectLabel(item.name) === projectLabel(groupName));
    const find = list => {
      for (const node of list) {
        if (space.withoutSpace ? !node.item.space && workstreamName(node.item) === space.name && (node.item.machine ?? null) === (space.machine ?? null) : node.item.space?.id === space.id) return node;
        const found = find(node.children);
        if (found) return found;
      }
      return null;
    };
    const node = group ? find(spaceTree(group)) : null;
    if (!node) return null;
    nodes = [node];
  }
  const layouts = new Map(machines().map(item => [item.name ?? null, item.layout]));
  const ready = machine => layouts.get(machine) === "ready" || (machine === null && !layouts.has(null));
  return nodes.flatMap(subtreeSpaces).filter(item => ready(item.machine ?? null));
}

// A by-name archive key is shared by every same-named row on that machine, so archiving one would hide the other project's row too.
export function sharedArchiveName(key, groupName, notes = []) {
  if (key.startsWith("space:") || key.startsWith(JSON.stringify(["\u0000project"]).slice(0, -1))) return false;
  const [machine, name] = JSON.parse(key), visit = node => (workstreamName(node.item) === name && (node.item.space?.machine ?? node.item.machine ?? null) === machine) || node.children.some(visit);
  return groupSpaces(spaces(), notes, projectOverrides(), promotedProjects(), knownWorkstreams(), taskRoots())
    .some(group => projectLabel(group.name) !== projectLabel(groupName ?? "") && spaceTree(group).some(visit));
}

// Addresses of the agents in these spaces Archive asks about first: any that isn't done or idle. Read live.
export function unsettledAgents(closing) {
  const ids = new Set(closing.map(space => space.id)), byAddress = new Map(terminals().map(terminal => [terminal.address, terminal])), acks = shared("workstreams.acks");
  return agents().filter(agent => ids.has(agent.space) && !byAddress.get(agent.address)?.parent)
    .filter(agent => !["done", "idle"].includes(effectiveStatus(agent, byAddress.get(agent.address), acks))).map(agent => agent.address);
}

const tabIds = closing => closing.flatMap(space => (space.tabs ?? []).map(tab => tab.id));

// Archived work stops running: archiving closes the tabs it puts away. Unarchiving reopens nothing.
export function archiveRows(key, archive, taskMachine, closing, notes = []) {
  setArchived(key, archive, taskMachine);
  if (!archive) return;
  for (const space of closing) {
    const { group } = workstreamNode(space, notes);
    if (group && mainItem(group)?.space?.id === space.id) rememberProject(group.name, space.id);
    run("space.close", { id: space.id, confirmed: true });
  }
}

export const taskRoots = () => shared("workstreams.taskRoots") ?? {};

// Called once per sidebar snapshot, including derived nodes. Tasks are deliberately ephemeral.
export function rememberWorkstreams(groups, blocked = new Set(), registryReady = true) {
  const saved = knownWorkstreams(), suppressed = taskRoots(), archived = archivedWorkstreams(), seen = new Set(), live = new Map(), byId = new Map();
  const all = spaces(), layouts = machines(), ready = new Set(layouts.filter(machine => machine.layout === "ready").map(machine => machine.name ?? null));
  const listed = new Set(all.map(space => space.machine ?? null));
  const localReady = ready.has(null) || !layouts.some(layout => layout.name == null);
  for (const group of groups) for (const { space } of group.items) {
    const machine = space.machine ?? null, key = knownKey(machine, space.name);
    if (!live.has(key)) live.set(key, space.id);
    if (machine === null ? localReady : ready.has(machine)) byId.set(knownKey(machine, space.id), space);
  }

  // Find all direct moves first, then match spaceless descendants by their nearest renamed prefix.
  const moves = new Map(), byProject = new Map(), cancelled = new Set(), byIdentity = new Map();
  for (const [key, record] of Object.entries(saved)) {
    const id = record?.spaceId ?? record?.deferredId;
    if (id) byIdentity.set(knownKey(record.machine, id), key);
  }
  for (const [key, record] of Object.entries(saved)) {
    const id = record?.spaceId ?? record?.deferredId;
    const space = typeof record?.name === "string" && typeof record.project === "string" && id && byId.get(knownKey(record.machine, id));
    if (space && space.name !== record.name && !blocked.has(key) && !blocked.has(knownKey(record.machine, space.name))) {
      const move = { record, name: space.name };
      moves.set(key, move);
      const projectKey = JSON.stringify([projectLabel(record.project), projectLabel(record.name)]);
      byProject.set(projectKey, byProject.has(projectKey) ? null : { key, move });
    }
  }
  // A blocked descendant must retain its destination after its parent has moved.
  // Store it on the remembered source so deleting that source also removes the retry.
  for (const [key, record] of Object.entries(saved)) {
    if (!record?.deferredName || moves.has(key) || blocked.has(key) || blocked.has(knownKey(record.machine, record.deferredName))) continue;
    const id = record.spaceId ?? record.deferredId;
    const current = id && byId.get(knownKey(record.machine, id));
    if (current) {
      if (current.name === record.name) cancelled.add(key);
      continue;
    }
    if (record.spaceId && (!ready.has(record.machine ?? null) || (record.machine != null && !listed.has(record.machine)))) continue;
    let name = record.deferredName;
    const separators = /:\s+/g;
    let separator;
    while ((separator = separators.exec(record.deferredName))) {
      const prefix = record.deferredName.slice(0, separator.index), local = moves.get(knownKey(record.machine, prefix));
      const other = byProject.get(JSON.stringify([projectLabel(record.project), projectLabel(prefix)]));
      const parent = local && projectLabel(local.record.project) === projectLabel(record.project) ? local : other?.move;
      if (parent) name = parent.name + record.deferredName.slice(separator.index);
    }
    if (!blocked.has(knownKey(record.machine, name))) moves.set(key, { record, name });
  }
  for (const [key, record] of Object.entries(saved)) {
    if (typeof record?.name !== "string" || typeof record.project !== "string" || moves.has(key) || cancelled.has(key) || blocked.has(key) || (record.spaceId && (byId.has(knownKey(record.machine, record.spaceId)) || !ready.has(record.machine ?? null) || (record.machine != null && !listed.has(record.machine))))) continue;
    const separators = /:\s+/g;
    let separator, parent;
    while ((separator = separators.exec(record.name))) {
      const prefix = record.name.slice(0, separator.index), sameKey = knownKey(record.machine, prefix);
      const local = moves.get(sameKey), other = byProject.get(JSON.stringify([projectLabel(record.project), projectLabel(prefix)]));
      const candidate = local && projectLabel(local.record.project) === projectLabel(record.project) ? { key: sameKey, move: local } : other;
      const same = saved[sameKey];
      if (candidate && (!same || candidate.key === sameKey || (!same.spaceId && !same.hadSpace))) parent = { ...candidate, index: separator.index };
    }
    if (parent) {
      const name = parent.move.name + record.name.slice(parent.index);
      const id = parent.move.record.spaceId ?? parent.move.record.deferredId;
      const parentId = parent.move.parentId ?? parent.move.record.deferredParent ?? (id && knownKey(parent.move.record.machine, id));
      if (!blocked.has(knownKey(record.machine, name))) moves.set(key, { record, name, parent: parent.key, parentId });
    }
  }
  // A deferred child follows the same parent identity, even on another machine.
  for (const [key, move] of moves) {
    const identity = move.record.deferredParent;
    if (!identity) continue;
    const parentKey = byIdentity.get(identity), parent = saved[parentKey], parentMove = moves.get(parentKey);
    if (!parent || cancelled.has(parentKey) || (!parent.deferredName && !parentMove)) {
      moves.delete(key);
      cancelled.add(key);
      continue;
    }
    move.parentId = identity;
    if (!parentMove) { move.waiting = true; continue; }
    move.parent = parentKey;
    const separators = /:\s+/g;
    let separator;
    while ((separator = separators.exec(move.record.name))) if (projectLabel(move.record.name.slice(0, separator.index)) === projectLabel(parent.name)) {
      move.name = parentMove.name + move.record.name.slice(separator.index);
      break;
    }
  }
  // A real destination cannot represent two identities. Propagate conflicts through moves in linear time.
  const dependents = new Map(), destinations = new Map(), conflicts = [], deferred = new Set(), deferredMoves = new Map();
  const depend = (key, child) => { if (!dependents.has(key)) dependents.set(key, []); dependents.get(key).push(child); };
  for (const [key, move] of moves) {
    const destination = knownKey(move.record.machine, move.name), occupied = saved[destination];
    if (move.parent) depend(move.parent, key);
    if (move.waiting) conflicts.push(key);
    if (moves.has(destination)) depend(destination, key);
    else if (occupied?.spaceId || occupied?.hadSpace) conflicts.push(key);
    if (destinations.has(destination)) conflicts.push(key, destinations.get(destination));
    else destinations.set(destination, key);
  }
  for (let index = 0; index < conflicts.length; index++) {
    const key = conflicts[index], move = moves.get(key);
    if (!move) continue;
    moves.delete(key);
    deferred.add(key);
    deferredMoves.set(key, move);
    deferred.add(knownKey(move.record.machine, move.name));
    conflicts.push(...(dependents.get(key) ?? []));
  }

  let next = saved, nextSuppressed = suppressed;
  for (const key of cancelled) {
    if (next === saved) next = { ...saved };
    const { deferredName: _, deferredParent: _parent, deferredId: _id, ...record } = next[key];
    next[key] = record;
  }
  for (const [key, move] of deferredMoves) {
    const record = next[key], parentId = (move.waiting || (move.parent && deferredMoves.has(move.parent))) ? move.parentId : undefined;
    const id = record.deferredId ?? (!move.parent && record.spaceId ? record.spaceId : undefined);
    if (record.deferredName === move.name && record.deferredParent === parentId && record.deferredId === id) continue;
    if (next === saved) next = { ...saved };
    const { deferredParent: _parent, deferredId: _id, ...rest } = record;
    next[key] = { ...rest, deferredName: move.name, ...(parentId ? { deferredParent: parentId } : {}), ...(id ? { deferredId: id } : {}) };
  }
  // A collision delays the key move, not observing that its space has closed.
  for (const [key, record] of Object.entries(next)) {
    const machine = record?.machine ?? null, id = record?.spaceId;
    if (!record?.deferredName || !id || byId.has(knownKey(machine, id)) || !ready.has(machine) || (machine !== null && !listed.has(machine))) continue;
    if (next === saved) next = { ...saved };
    const { spaceId: _id, ...rest } = record;
    const archiveId = record.archiveId ?? (archived[`space:${id}`] ? id : undefined);
    next[key] = { ...rest, hadSpace: true, closedAt: record.closedAt ?? Date.now(), ...(archiveId ? { archiveId } : {}) };
  }
  const rowMoves = new Map();
  if (moves.size) {
    if (next === saved) next = { ...saved };
    for (const [key, move] of moves) { move.record = next[key] ?? move.record; delete next[key]; }
    for (const { record, name } of moves.values()) {
      const destination = knownKey(record.machine, name);
      const aliases = record.noteNames ?? [], matches = groups[0]?.matches;
      const noteNames = !registryReady || matches?.has(record.name) ? [...new Set([...aliases, record.name])] : aliases;
      const { deferredName: _, deferredParent: _parent, deferredId: _id, ...rest } = record;
      next[destination] = { ...rest, name, ...(noteNames.length ? { noteNames } : {}) };
      const oldRow = workstreamKey({ name: record.name, group: record.project, machine: record.machine });
      const newRow = workstreamKey({ name, group: record.project, machine: record.machine });
      rowMoves.set(oldRow, newRow);
    }
    const archived = shared("workstreams.archived");
    if (archived && typeof archived === "object" && !Array.isArray(archived)) {
      let updated = archived;
      for (const key of moves.keys()) if (Object.prototype.hasOwnProperty.call(archived, key)) {
        if (updated === archived) updated = { ...archived };
        delete updated[key];
      }
      if (updated !== archived) {
        for (const [key, move] of moves) if (Object.prototype.hasOwnProperty.call(archived, key)) updated[knownKey(move.record.machine, move.name)] = archived[key];
        setShared("workstreams.archived", updated);
      }
    }
    for (const stateKey of ["workstreams.collapsed", "workstreams.expanded", "workstreams.prsCollapsed"]) {
      const value = shared(stateKey);
      if (Array.isArray(value) && value.some(key => rowMoves.has(key))) setShared(stateKey, [...new Set(value.map(key => rowMoves.get(key) ?? key))]);
    }
    const filter = shared("workstreams.prsFilter");
    if (filter?.workstream && rowMoves.has(filter.workstream)) setShared("workstreams.prsFilter", { ...filter, workstream: rowMoves.get(filter.workstream) });
    const placements = shared("workstreams.prs");
    if (placements && typeof placements === "object") {
      let updated = placements;
      for (const [key, placement] of Object.entries(placements)) {
        const workstream = placement?.workstream, move = workstream && moves.get(knownKey(workstream.machine, workstream.name));
        const target = rowMoves.get(placement?.space);
        if (!move && !target) continue;
        if (updated === placements) updated = { ...placements };
        updated[key] = { ...placement, ...(target ? { space: target } : {}), ...(move ? { workstream: { ...workstream, name: move.name } } : {}) };
      }
      if (updated !== placements) setShared("workstreams.prs", updated);
    }
  }
  for (const group of groups) for (const { key } of group.mergedKnownKeys ?? []) {
    if (blocked.has(key) || deferred.has(key) || !next[key] || next[key] !== saved[key]) continue;
    if (next === saved) next = { ...saved };
    delete next[key];
  }
  for (const group of groups) {
    if (group.tasks) continue;
    const visit = node => {
      const item = node.item, name = workstreamName(item), machine = item.space?.machine ?? item.machine ?? null;
      const key = knownKey(machine, name);
      const suppressedKey = knownKey(machine, projectLabel(name));
      if (item.space && suppressed[suppressedKey]) {
        if (nextSuppressed === suppressed) nextSuppressed = { ...suppressed };
        delete nextSuppressed[suppressedKey];
      }
      // The tree was built before the moves; do not recreate its old, spaceless nodes.
      if (!seen.has(key) && (item.space || !moves.has(key))) {
        seen.add(key);
        const existing = next[key], spaceId = live.get(key) ?? (ready.has(machine) && (machine === null || listed.has(machine)) ? undefined : existing?.spaceId);
        const hadSpace = Boolean(existing?.hadSpace || existing?.spaceId || spaceId);
        const closedAt = !spaceId && hadSpace ? existing?.closedAt ?? Date.now() : undefined;
        if (!blocked.has(key) && !deferred.has(key) && (!existing || existing.spaceId !== spaceId || Boolean(existing.hadSpace) !== hadSpace || existing.closedAt !== closedAt)) {
          if (next === saved) next = { ...saved };
          const { spaceId: _spaceId, closedAt: _closedAt, archiveId: _archiveId, ...rest } = existing ?? {};
          const archiveId = (existing?.archiveId && archived[`space:${existing.archiveId}`] ? existing.archiveId : undefined)
            ?? (existing?.spaceId && archived[`space:${existing.spaceId}`] ? existing.spaceId : undefined);
          next[key] = { ...rest, name, machine, project: existing?.project ?? group.name, ...(spaceId ? { spaceId } : {}), ...(archiveId ? { archiveId } : {}), ...(hadSpace ? { hadSpace: true } : {}), ...(closedAt !== undefined ? { closedAt } : {}), ...((!existing && !registryReady) || existing?.tentative ? { tentative: true } : {}) };
        }
      }
      for (const child of node.children) visit(child);
    };
    for (const node of spaceTree(group)) visit(node);
  }
  // Only real or still-blocked records can keep a derived ancestor alive.
  const ancestors = new Set();
  for (const [key, record] of Object.entries(next)) if (typeof record?.name === "string" && typeof record.project === "string" && (record.hadSpace || record.spaceId || blocked.has(key))) {
    const separators = /:\s+/g;
    let separator;
    while ((separator = separators.exec(record.name))) ancestors.add(JSON.stringify([projectLabel(record.project), projectLabel(record.name.slice(0, separator.index))]));
  }
  for (const [key, record] of Object.entries(next)) {
    if (typeof record?.name === "string" && typeof record.project === "string" && !record.hadSpace && !record.spaceId && !blocked.has(key) && !deferred.has(key) && !ancestors.has(JSON.stringify([projectLabel(record.project), projectLabel(record.name)]))) {
      if (next === saved) next = { ...saved };
      delete next[key];
    }
  }
  if (nextSuppressed !== suppressed) setShared("workstreams.taskRoots", nextSuppressed);
  if (next !== saved) setShared("workstreams.known", next);
  return next;
}

// Initial renders may precede the note scan; update only those provisional project assignments.
export function reconcileTentative(groups) {
  const saved = knownWorkstreams(), projects = new Map(), next = { ...saved };
  for (const group of groups) {
    if (group.tasks) continue;
    const visit = node => {
      const item = node.item;
      projects.set(knownKey(item.space?.machine ?? item.machine ?? null, workstreamName(item)), group.name);
      for (const child of node.children) visit(child);
    };
    for (const node of spaceTree(group)) visit(node);
  }
  for (const [key, record] of Object.entries(saved)) if (record.tentative) {
    const { tentative: _, ...rest } = record;
    next[key] = { ...rest, project: projects.get(key) ?? record.project };
  }
  setShared("workstreams.known", next);
}

function moveKnown(node, name, project, cascade = true, prefix = workstreamName(node.item), apply = true) {
  const saved = knownWorkstreams(), next = { ...saved };
  const changes = [], archiveChanges = [], prefixes = new Set([prefix, workstreamName(node.item)].map(projectLabel));
  const visit = current => {
    const original = workstreamName(current.item), machine = current.item.space?.machine ?? current.item.machine ?? null;
    const oldKey = knownKey(machine, original), record = saved[oldKey];
    let renamed = original;
    if (current === node) renamed = name;
    else {
      const separators = /:\s+/g;
      let separator;
      while ((separator = separators.exec(original))) if (prefixes.has(projectLabel(original.slice(0, separator.index)))) { renamed = name + original.slice(separator.index); break; }
    }
    if (renamed !== original) archiveChanges.push({ oldKey, newKey: knownKey(machine, renamed) });
    if (record) {
      delete next[oldKey];
      const { tentative, noteNames, deferredName, deferredParent, deferredId, ...rest } = record;
      changes.push({ oldKey, record: { ...rest, ...(noteNames && original === renamed ? { noteNames } : {}), ...(deferredName && original === renamed ? { deferredName, ...(deferredParent ? { deferredParent } : {}), ...(deferredId ? { deferredId } : {}) } : {}), ...(tentative && !project ? { tentative: true } : {}), name: renamed, project: project ?? record.project } });
    }
    if (cascade) for (const child of current.children) visit(child);
  };
  visit(node);
  for (const change of changes) {
    const key = knownKey(change.record.machine, change.record.name);
    if (next[key]) throw new Error(`A workstream named ${change.record.name} already exists on this machine`);
    next[key] = change.record;
  }
  if (apply) {
    if (changes.length) setShared("workstreams.known", next);
    const archived = archivedWorkstreams(), selected = archiveChanges.filter(change => archived[change.oldKey]);
    if (selected.length) {
      const moved = { ...archived };
      for (const change of selected) delete moved[change.oldKey];
      for (const change of selected) moved[change.newKey] = true;
      setShared("workstreams.archived", moved);
    }
  }
  return changes.map(change => change.oldKey);
}

function deleteSelection(name, machine, notes = []) {
  const saved = knownWorkstreams(), key = knownKey(machine, name);
  if (!saved[key]) throw new Error(`Unknown workstream: ${name}`);
  const unavailable = new Set(machines().filter(item => item.layout === "unavailable").map(item => item.name ?? null));
  const groups = groupSpaces(spaces().filter(item => !unavailable.has(item.machine ?? null)), notes, projectOverrides(), promotedProjects(), saved, taskRoots());
  const targets = [];
  const find = node => {
    if (workstreamName(node.item) === name && (node.item.space?.machine ?? node.item.machine ?? null) === machine) targets.push(node);
    else for (const child of node.children) find(child);
  };
  for (const group of groups) if (!group.tasks) for (const node of spaceTree(group)) find(node);
  if (!targets.length) throw new Error(`Unknown workstream: ${name}`);
  const members = [];
  const visit = node => {
    members.push(node.item);
    for (const child of node.children) visit(child);
  };
  for (const target of targets) visit(target);
  const identities = new Set(members.map(item => knownKey(item.space?.machine ?? item.machine, workstreamName(item))));
  const aliases = groups.flatMap(group => [...(group.mergedKnownKeys ?? []), ...(group.hiddenRenameAliases ?? [])].filter(entry => identities.has(entry.owner)).map(entry => entry.key));
  return { members, aliases };
}
const offlineSuffix = " is offline; delete it once it's back";
const offlineMessage = (machine, action = "delete") => `${machine ?? "local machine"} is offline; ${action} it once it's back`;


function requireOnline(members, action, saved = knownWorkstreams()) {
  const layouts = new Map(machines().map(item => [item.name ?? null, item.layout]));
  const listed = new Set(spaces().map(space => space.machine ?? null));
  for (const item of members) {
    const machine = item.space?.machine ?? item.machine ?? null, layout = layouts.get(machine);
    const offline = layout === "unavailable" || layout === "loading" || (machine !== null && (layout !== "ready" || !listed.has(machine)));
    if (offline && (item.space || saved[knownKey(machine, workstreamName(item))]?.spaceId)) throw new Error(offlineMessage(machine, action));
  }
}

function requireDeletable(members, saved) { requireOnline(members, "delete", saved); }

function requireRenameable(node) {
  const nodes = [node], members = [];
  for (let index = 0; index < nodes.length; index++) {
    members.push(nodes[index].item);
    nodes.push(...nodes[index].children);
  }
  requireOnline(members, "rename");
}

function forgetMembers(members, aliases, saved = knownWorkstreams()) {
  const next = { ...saved };
  for (const key of aliases) delete next[key];
  for (const item of members) delete next[knownKey(item.space?.machine ?? item.machine, workstreamName(item))];
  const archived = archivedWorkstreams(), remaining = { ...archived };
  for (const key of aliases) delete remaining[key];
  for (const item of members) {
    const key = knownKey(item.space?.machine ?? item.machine, workstreamName(item));
    delete remaining[key];
    if (item.space?.id) delete remaining[`space:${item.space.id}`];
    if (saved[key]?.archiveId) delete remaining[`space:${saved[key].archiveId}`];
  }
  if (Object.keys(remaining).length !== Object.keys(archived).length) setShared("workstreams.archived", remaining);
  setShared("workstreams.known", next);
}

function deleteMembers(members, aliases, saved) {
  const tabsClosed = members.reduce((count, item) => count + (item.space?.tabs?.length ?? 0), 0), ids = [];
  for (const item of members) if (item.space) {
    run("space.close", { id: item.space.id, confirmed: true });
    ids.push(item.space.id);
  }
  if (ids.length) setShared("workstreams.deleting", [...new Set([...(shared("workstreams.deleting") ?? []), ...ids])]);
  forgetMembers(members, aliases, saved);
  return { ok: true, deleted: [...new Set(members.map(workstreamName))], tabsClosed };
}

export function deleteWorkstream(name, machine, notes = []) {
  const saved = knownWorkstreams(), { members, aliases } = deleteSelection(name, machine, notes);
  requireDeletable(members, saved);
  return deleteMembers(members, aliases, saved);
}

function projectSelection(name, notes) {
  const saved = knownWorkstreams(), unavailable = new Set(machines().filter(item => item.layout === "unavailable").map(item => item.name ?? null));
  const deleting = new Set(shared("workstreams.deleting") ?? []);
  const groups = groupSpaces(spaces().filter(item => !deleting.has(item.id) && !unavailable.has(item.machine ?? null)), notes, projectOverrides(), promotedProjects(), saved, taskRoots());
  const label = projectLabel(name), group = groups.find(item => !item.tasks && projectLabel(item.name) === label);
  const note = group?.projectNote ?? notes.find(item => item.type === "project-index" && projectLabel(item.file) === label) ?? null;
  const placements = shared("workstreams.prs") ?? {};
  if (!group && !note?.spaces?.length && !note?.prefix && !linkedPulls(note).length && !Object.values(placements).some(item => typeof item?.project === "string" && projectLabel(item.project) === label)) throw new Error(`Unknown project: ${name}`);
  const collect = group => {
    const items = [];
    const visit = node => { items.push(node.item); for (const child of node.children) visit(child); };
    for (const node of group ? spaceTree(group) : []) visit(node);
    return items;
  };
  const members = collect(group), aliases = [...(group?.mergedKnownKeys ?? []), ...(group?.hiddenRenameAliases ?? [])].map(entry => entry.key);
  const namesFor = item => linkedNames({ name: workstreamName(item), machine: item.space?.machine ?? item.machine }, saved);
  const others = new Set(groups.filter(item => item !== group).flatMap(item => collect(item).flatMap(namesFor)));
  return { members, aliases, note, names: [...new Set(members.flatMap(namesFor))].filter(item => !others.has(item)) };
}

export async function deleteProject(name, dirs, notes = [], permit = null) {
  const selection = projectSelection(name, notes);
  requireDeletable(selection.members);
  const paths = selection.names.length ? await matchedNotes(dirs, selection.names, active) : [];
  if (permit && !(await permit())) return null;
  const identity = value => JSON.stringify([value.members.map(item => [item.space?.id ?? null, item.space?.machine ?? item.machine ?? null, workstreamName(item)]), value.aliases, value.note?.path, value.names]);
  const cancelled = Symbol("cancelled delete request");
  let result;
  try {
    await transaction(active, async journal => {
      for (const path of paths) if (path !== selection.note?.path) {
        await updateNote(path, text => {
          const linked = parseNote(path, text)?.spaces ?? [];
          for (const name of selection.names) if (linked.includes(name)) text = editSpaces(text, { remove: name });
          return text;
        }, journal, active);
      }
      if (selection.note) await updateNote(selection.note.path, unlinkProjectNote, journal, active);
      for (const entry of journal) if (await readTextFile(entry.path) !== entry.after) throw new Error(`Note changed while deleting project: ${entry.path}`);
      if (permit && !(await permit())) throw cancelled;
      const current = projectSelection(name, notes);
      requireDeletable(current.members);
      if (identity(current) !== identity(selection)) throw new Error("The project changed; try deleting it again");
      result = deleteMembers(current.members, current.aliases, knownWorkstreams());
    });
  } catch (error) {
    if (error === cancelled) return null;
    throw error;
  }
  const placements = shared("workstreams.prs") ?? {}, label = projectLabel(name);
  const remaining = Object.fromEntries(Object.entries(placements).filter(([, item]) => typeof item?.project !== "string" || projectLabel(item.project) !== label));
  if (Object.keys(remaining).length !== Object.keys(placements).length) setShared("workstreams.prs", remaining);
  if (archivedWorkstreams()[archivedProjectKey(name)]) setArchived(archivedProjectKey(name), false);
  return result;
}


const pendingCreations = new Map();

function requestTarget(name, machine, notes) {
  const groups = groupSpaces(spaces(), notes, projectOverrides(), promotedProjects(), knownWorkstreams(), taskRoots());
  const matches = [];
  const visit = (node, group) => {
    if (workstreamName(node.item) === name && (node.item.space?.machine ?? node.item.machine ?? null) === machine) matches.push({ node, group });
    for (const child of node.children) visit(child, group);
  };
  for (const group of groups) for (const node of spaceTree(group)) visit(node, group);
  if (!matches.length) throw new Error(`Unknown workstream: ${name}`);
  if (matches.length > 1) throw new Error(`More than one workstream named ${name} exists on this machine`);
  const { node, group } = matches[0];
  return { node, target: node.item.space ?? { name, machine, group: group.tasks ? null : group.name, withoutSpace: true } };
}

function requestProject(name, notes) {
  const groups = groupSpaces(spaces(), notes, projectOverrides(), promotedProjects(), knownWorkstreams(), taskRoots());
  const group = groups.find(item => !item.tasks && projectLabel(item.name) === projectLabel(name));
  const note = notes.find(item => item.type === "project-index" && projectLabel(item.file) === projectLabel(name));
  if (!group && !note) throw new Error(`Unknown project: ${name}`);
  return group?.name ?? note.file;
}

async function executeRequest(request, notes, dirs, alive, permit) {
  const { kind, name, machine } = request;
  if (kind === undefined || kind === "delete") return deleteWorkstream(name, machine, notes);
  if (kind === "project") return deleteProject(name, dirs, notes, permit);
  if (kind === "new") {
    if (!machines().some(item => (item.name ?? null) === machine && item.layout === "ready")) throw new Error("The machine layout is not ready");
    const key = knownKey(machine, name), now = Date.now();
    for (const [pending, expires] of pendingCreations) if (expires <= now) pendingCreations.delete(pending);
    const pendingProjects = shared("workstreams.pendingProjects") ?? {};
    const reserved = Object.entries(pendingProjects).some(([pendingName, pending]) => pending?.expires > now && (pending.machine ?? null) === machine && (pending.name ?? pendingName) === name);
    if (spaces().some(item => item.name === name && (item.machine ?? null) === machine) || knownWorkstreams()[key] || pendingCreations.has(key) || reserved) throw new Error(`A workstream named ${name} already exists on this machine`);
    ensureActive(alive);
    pendingCreations.set(key, now + 60000);
    try { await createWorkstream(name, null, alive, { machine, folder: request.folder, focus: request.focus }); }
    catch (error) { pendingCreations.delete(key); throw error; }
    return { ok: true, name, machine };
  }
  const { node, target } = requestTarget(name, machine, notes);
  if (kind === "open") {
    requireSpace(target, notes);
    if (target.withoutSpace || !target.tabs?.length) throw new Error(`Workstream has no tabs: ${name}`);
    run("space.select", { id: target.id });
    run("tab.select", { id: target.tabs[0].id });
    return { ok: true, name, machine };
  }
  if (kind === "mark-done") {
    requireOnline((function members(root) { return [root.item, ...root.children.flatMap(members)]; })(node), "mark done");
    const ids = new Set(subtreeSpaces(node).map(space => space.id));
    const terminalByAddress = new Map(terminals().map(terminal => [terminal.address, terminal]));
    const addresses = agents().filter(agent => ids.has(agent.space) && !terminalByAddress.get(agent.address)?.parent).map(agent => agent.address);
    markAgentsDone(addresses);
    return { ok: true, name, machine };
  }
  const destination = request.project ? requestProject(request.project, notes) : null;
  await renameWorkstream(target, kind === "move" ? name : request.newName, dirs, alive, notes, destination, true, null, permit);
  return { ok: true, name: kind === "move" ? name : request.newName, machine, ...(destination ? { project: destination } : {}) };
}

export async function processDeleteRequests(dir, notes = [], now = Date.now(), dirs = [], registryReady = () => true, onDeferred = () => {}) {
  const started = Date.now(), current = () => now + Date.now() - started;
  let changed = false;
  const listing = await exec("find", [dir, "-maxdepth", "1", "-type", "f", "-name", "*.request.json", "-print0"], { timeout: 5000 });
  if (listing.code !== 0) return false;
  for (const path of listing.stdout.split("\0").filter(Boolean)) {
    const text = await readTextFile(path);
    if (text === null) continue;
    let request;
    try { request = JSON.parse(text); } catch { continue; }
    if (!request || typeof request.id !== "string" || !/^[a-zA-Z0-9-]+$/.test(request.id) || path !== `${dir}/${request.id}.request.json`) continue;
    if (!Number.isFinite(request.at) || current() - request.at >= 10000 || request.at > current() + 5000) continue;
    const resultPath = `${dir}/${request.id}.result.json`;
    if (await readTextFile(resultPath) !== null) continue;
    const cached = shared("workstreams.deleteResults") ?? {};
    let result = cached[request.id]?.at === request.at ? cached[request.id].result : null;
    if (!result) {
      if (await readTextFile(path) !== text || current() - request.at >= 10000) continue;
      try {
        if (typeof request.name !== "string" || !request.name.trim() || !(request.machine === null || typeof request.machine === "string") || ![undefined, "delete", "project", "rename", "move", "new", "mark-done", "open"].includes(request.kind)
          || (request.kind === "rename" && (typeof request.newName !== "string" || !request.newName.trim()))
          || (request.kind === "move" && (typeof request.project !== "string" || !request.project.trim()))
          || (request.project !== undefined && (typeof request.project !== "string" || !request.project.trim()))
          || (request.folder !== undefined && (typeof request.folder !== "string" || !request.folder))
          || (request.focus !== undefined && typeof request.focus !== "boolean")) throw new Error("Invalid workstream request");
        if (!registryReady()) {
          const loading = `${dir}/${request.id}.loading.json`;
          if (await readTextFile(loading) === null) {
            try { await writeTextFile(loading, "", null); }
            catch (error) { if (await readTextFile(loading) === null) throw error; }
          }
          onDeferred();
          continue;
        }
        const currentNotes = typeof notes === "function" ? notes() : notes;
        result = await executeRequest(request, currentNotes, dirs, () => current() - request.at < 10000, async () => await readTextFile(path) === text && current() - request.at < 10000);
      } catch (error) { result = { ok: false, error: message(error) }; }
      if (!result) continue;
      const recent = Object.fromEntries(Object.entries(cached).filter(([, entry]) => current() - entry.at < 10000));
      setShared("workstreams.deleteResults", { ...recent, [request.id]: { at: request.at, result } });
      changed = true;
    }
    try { await writeTextFile(resultPath, JSON.stringify(result), null); }
    catch (error) {
      if (await readTextFile(resultPath) === null) notify({ title: "Workstream request result failed", body: message(error), level: "error" });
    }
  }
  return changed;
}

export function rememberProject(name, id) {
  if (!name) return;
  const key = projectLabel(name), saved = promotedProjects();
  if (!Object.prototype.hasOwnProperty.call(saved, key)) setShared("workstreams.promoted", { ...saved, [key]: id });
}

const activeRenames = new Map();

// A rename is visible in the model asynchronously, after its command returns.
export function pendingRenames(all, now = Date.now()) {
  const saved = shared("workstreams.renaming");
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
  return Object.fromEntries(Object.entries(saved).filter(([id, request]) => request.expires > now && (request.running
    ? activeRenames.get(id) === request.started
    : request.changes.some(change => all.some(space => space.id === change.id && space.name !== change.name)))));
}

export function showWorkstreamOverlay(spec) {
  const previous = shared(OVERLAY);
  if (typeof previous === "string") closeOverlay(previous);
  const id = openOverlay(spec);
  setShared(OVERLAY, id);
}

async function updateNote(path, change, journal, alive) {
  let before = await readTextFile(path);
  ensureActive(alive);
  if (before === null) throw new Error(`Note not found: ${path}`);
  for (let attempt = 0; attempt < 2; attempt++) {
    const after = change(before);
    if (after === before) return;
    try {
      await writeTextFile(path, after, before);
    } catch (error) {
      ensureActive(alive);
      if (attempt) throw error;
      const latest = await readTextFile(path);
      ensureActive(alive);
      if (latest === null || latest === before) throw error;
      before = latest;
      continue;
    }
    journal.push({ path, before, after });
    revision();
    ensureActive(alive);
    return;
  }
}

async function transaction(alive, work) {
  const journal = [];
  try {
    ensureActive(alive);
    await work(journal);
  } catch (error) {
    const failed = [];
    for (const entry of journal.reverse()) {
      try { await writeTextFile(entry.path, entry.before, entry.after); revision(); }
      catch { failed.push(entry.path); }
    }
    if (failed.length) throw new Error(`${message(error)}; could not roll back: ${failed.join(", ")}`);
    throw error;
  }
}

async function pathsIn(dirs, pattern, alive = active, strict = false) {
  const paths = new Set();
  for (const dir of dirs) {
    ensureActive(alive);
    let result, fallback = false;
    try {
      const args = pattern ? ["-l", "-0", "--no-ignore", "--no-hidden", "-g", "*.md", "-e", pattern, "--", dir]
        : ["--files", "-0", "--no-ignore", "--no-hidden", "-g", "*.md", "--", dir];
      result = await exec("rg", args, { timeout: 30000 });
    } catch {
      ensureActive(alive);
      fallback = true;
      try { result = await exec("find", [dir, "-type", "d", "-name", ".*", "-prune", "-o", "-type", "f", "-name", "*.md", "-print0"], { timeout: 30000 }); }
      catch (error) { ensureActive(alive); if (strict) throw error; continue; }
    }
    ensureActive(alive);
    if (result.code !== 0 && (fallback || result.code !== 1)) {
      if (strict) throw new Error((result.stderr || "Could not scan notes").trim());
      continue;
    }
    const found = result.stdout.split("\0").filter(path => /\.md$/i.test(path));
    if (!fallback || !pattern) { for (const path of found) paths.add(path); continue; }
    for (let i = 0; i < found.length; i += 128) {
      let matches;
      try { matches = await exec("grep", ["-l", "--null", "-E", "-e", pattern, "--", ...found.slice(i, i + 128)], { timeout: 30000 }); }
      catch (error) { ensureActive(alive); if (strict) throw error; continue; }
      ensureActive(alive);
      if (matches.code > 1) { if (strict) throw new Error((matches.stderr || "Could not scan notes").trim()); continue; }
      for (const path of matches.stdout.split("\0")) if (/\.md$/i.test(path)) paths.add(path);
    }
  }
  return [...paths].sort((a, b) => a.localeCompare(b));
}

export const registryPaths = dirs => pathsIn(dirs, "^herdr_(spaces|prefix):|^type:.*project-index", active, true);

async function matchedNotes(dirs, names, alive) {
  const paths = await pathsIn(dirs, "^herdr_spaces:", alive, true);
  ensureActive(alive);
  const matches = [];
  for (const path of paths) {
    const text = await readTextFile(path);
    ensureActive(alive);
    if (text === null) throw new Error(`Note not found: ${path}`);
    if (parseNote(path, text)?.spaces.some(name => names.includes(name))) matches.push(path);
  }
  return matches;
}

function requireSpace(space, notes = []) {
  if (space.withoutSpace) {
    const all = spaces();
    const groups = groupSpaces(all, notes, projectOverrides(), promotedProjects(), knownWorkstreams(), taskRoots());
    const group = space.group && groups.find(item => projectLabel(item.name) === projectLabel(space.group));
    const candidates = space.group ? (group?.items.map(item => item.space) ?? []) : all;
    const label = projectLabel(space.name);
    if (candidates.some(item => projectLabel(item.name) === label) || (!knownWorkstreams()[knownKey(space.machine, space.name)] && !candidates.some(item => projectLabel(item.name).startsWith(label) && /^:\s+/.test(projectLabel(item.name).slice(label.length))))) throw new Error("The workstream no longer exists or its name changed");
    if (!machines().some(machine => machine.name === (space.machine ?? null) && machine.layout === "ready")) throw new Error("The workstream's machine layout is not ready");
    return;
  }
  const current = spaces().find(item => item.id === space.id);
  if (!current || current.name !== space.name) throw new Error("The workstream no longer exists or its name changed");
  if (!machines().some(machine => machine.name === current.machine && machine.layout === "ready")) throw new Error("The workstream's machine layout is not ready");
}

function requireLocalLayout() {
  if (!machines().some(machine => machine.name == null && machine.layout === "ready")) throw new Error("The local machine layout is not ready");
}

const validPr = pr => Number.isInteger(pr?.number) && Boolean(pr.headRefName) && /^https:\/\/github\.com\//i.test(pr.url ?? "");
const prDetailsError = "PR branch details aren't available yet; try again after GitHub refreshes";

// space.new shows the space at once, but the shared model can update after the command returns.
export function reconcilePrPlacements(all, now = Date.now()) {
  const saved = shared("workstreams.pendingPrs");
  if (!saved || typeof saved !== "object" || Array.isArray(saved) || !Object.keys(saved).length) return;
  const placements = shared("workstreams.prs") ?? {};
  const pending = { ...saved }, updated = { ...placements };
  let changed = false, moved = false;
  for (const [key, request] of Object.entries(saved)) {
    if (request.expires <= now || placements[key]?.project !== request.project) {
      delete pending[key]; changed = true; continue;
    }
    const matches = all.filter(space => !space.machine && space.name === request.name && !request.previous.includes(space.id));
    if (matches.length !== 1) continue;
    updated[key] = { space: matches[0].id };
    delete pending[key]; changed = moved = true;
  }
  if (moved) setShared("workstreams.prs", updated);
  if (changed) setShared("workstreams.pendingPrs", pending);
}

// Preserve an explicitly assigned project while space.new reaches the shared model.
function trackNewWorkstream(space) {
  if (!space.group || space.group === "Tasks") return;
  const pending = shared("workstreams.pendingProjects") ?? {};
  setShared("workstreams.pendingProjects", { ...pending, [space.name]: { project: space.group, machine: space.machine ?? null, previous: spaces().map(item => item.id), expires: Date.now() + 60000 } });
}

export async function createWorkstream(name, _project, alive = active, options = null) {
  ensureActive(alive);
  run("space.new", options ? { name, ...(options.folder ? { folder: options.folder } : options.machine ? {} : { folder: home() }), machine: options.machine ?? "", focus: options.focus ?? false } : { name, folder: home() });
}

// A new project is a local space that is its own project, so it shows as one before it has a note.
// space.new returns before the space reaches spaces(), so the override waits in
// `workstreams.pendingProjects` until reconcilePendingProjects sees it; closing the dialog can't lose it.
export function createProject(name, notes = [], alive = active) {
  ensureActive(alive);
  requireLocalLayout();
  const label = projectLabel(name);
  if (spaces().some(space => projectLabel(space.name) === label)) throw new Error(`A space named "${name}" already exists`);
  const saved = shared("workstreams.pendingProjects");
  const pending = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  if (Object.entries(pending).some(([key, request]) => request?.expires > Date.now() && projectLabel(request.name ?? key) === label))
    throw new Error(`"${name}" is already being created`);
  if (Object.values(projectOverrides()).some(project => typeof project === "string" && projectLabel(project) === label)
      || groupSpaces(spaces(), notes, projectOverrides(), promotedProjects(), knownWorkstreams(), taskRoots()).some(group => !group.tasks && projectLabel(group.name) === label)
      || notes.some(note => (note.type === "project-index" && projectLabel(note.file) === label) || (note.prefix && projectLabel(note.prefix) === label)
        || (projectTarget(note.project) && projectLabel(projectTarget(note.project)) === label)))
    throw new Error(`"${name}" is already a project; use New workstream… in it`);
  setShared("workstreams.pendingProjects", { ...pending, [name]: { previous: spaces().map(space => space.id), expires: Date.now() + 60000 } });
  try { run("space.new", { name, folder: home(), machine: "" }); }
  catch (error) { setShared("workstreams.pendingProjects", pending); throw error; }
  reconcilePendingProjects(spaces());
}

export function reconcilePendingProjects(all, now = Date.now()) {
  const saved = shared("workstreams.pendingProjects");
  if (!saved || typeof saved !== "object" || Array.isArray(saved) || !Object.keys(saved).length) return;
  const pending = { ...saved };
  let overrides = null, changed = false;
  for (const [key, request] of Object.entries(saved)) {
    const name = request?.name ?? key;
    const live = request?.expires > now && Array.isArray(request.previous);
    const matches = live ? all.filter(space => (space.machine ?? null) === (request.machine ?? null) && space.name === name && !request.previous.includes(space.id)) : [];
    if (live && matches.length !== 1) continue;
    if (matches.length === 1) (overrides ??= { ...projectOverrides() })[matches[0].id] = request.project ?? name;
    delete pending[key]; changed = true;
  }
  if (overrides) setShared("workstreams.projects", overrides);
  if (changed) setShared("workstreams.pendingProjects", pending);
}

function renameSpace(space, name, followOwn = true) {
  const overrides = projectOverrides();
  const own = followOwn && overrides[space.id] === space.name;
  if (own) setShared("workstreams.projects", { ...overrides, [space.id]: name });
  try { run("space.rename", { id: space.id, name }); }
  catch (error) { if (own) setShared("workstreams.projects", overrides); throw error; }
}

function workstreamNode(space, notes) {
  const groups = groupSpaces(spaces(), notes, projectOverrides(), promotedProjects(), knownWorkstreams(), taskRoots());
  const find = nodes => {
    for (const node of nodes) {
      if (space.withoutSpace ? !node.item.space && workstreamName(node.item) === space.name && (node.item.machine ?? null) === (space.machine ?? null) : node.item.space?.id === space.id) return node;
      const found = find(node.children);
      if (found) return found;
    }
    return null;
  };
  for (const group of groups) {
    if (space.withoutSpace && space.group && projectLabel(group.name) !== projectLabel(space.group)) continue;
    const node = find(spaceTree(group));
    if (node) return { group, node };
  }
  return {};
}

function subtreeSpaces(node) {
  return [...(node.item.space ? [node.item.space] : []), ...node.children.flatMap(subtreeSpaces)];
}

function spacelessRenames(node, name, prefix) {
  const changes = [], prefixes = new Set([prefix, workstreamName(node.item)].map(projectLabel));
  const visit = current => {
    if (!current.item.space) {
      const original = workstreamName(current.item);
      if (current === node) changes.push({ space: { name: original, machine: current.item.machine }, name });
      else {
        const separators = /:\s+/g;
        let separator;
        while ((separator = separators.exec(original))) {
          if (prefixes.has(projectLabel(original.slice(0, separator.index)))) {
            changes.push({ space: { name: original, machine: current.item.machine }, name: name + original.slice(separator.index) });
            break;
          }
        }
      }
    }
    for (const child of current.children) visit(child);
  };
  visit(node);
  return changes;
}

export async function renameWorkstream(space, name, dirs, alive = active, notes = [], destination = null, cascade = true, linkTo = null, permit = null) {
  if (name === space.name && !destination) return;
  requireSpace(space, notes);
  const { group, node } = workstreamNode(space, notes);
  if (space.withoutSpace && !node) throw new Error("The workstream no longer exists or its name changed");
  if (permit && !await permit()) throw new Error("Workstream request expired");
  if (name === space.name && destination && node) {
    ensureActive(alive);
    requireRenameable(node);
    moveKnown(node, name, destination, true, name, false);
    if (group && !space.withoutSpace && mainItem(group)?.space?.id === space.id) rememberProject(group.name, space.id);
    const members = subtreeSpaces(node);
    if (members[0]) rememberProject(destination, members[0].id);
    const overrides = { ...projectOverrides() };
    for (const member of members) overrides[member.id] = destination;
    setShared("workstreams.projects", overrides);
    moveKnown(node, name, destination);
    return;
  }
  const projectMain = group && mainItem(group);
  const main = cascade && projectMain && (space.withoutSpace
    ? !projectMain.space && projectMain.name === space.name && (projectMain.machine ?? null) === (space.machine ?? null)
    : projectMain.space?.id === space.id);
  const prefix = main ? group.prefix || space.name : space.name;
  if (node && cascade) requireRenameable(node);
  if (node) moveKnown(node, name, destination ?? (main && !group.projectNote ? name : null), cascade, prefix, false);
  const changes = node && cascade ? subtreeRenames(node, name, prefix) : space.withoutSpace ? [] : [{ space, name }];
  const projectNote = group?.projectNote;
  const prefixNotes = main && !destination && !linkTo && !/:\s/.test(name) && projectNote?.type === "project-index"
    && (projectNote.prefix ? group.prefix && projectLabel(projectNote.prefix) === projectLabel(group.prefix)
      : projectLabel(projectNote.file) === projectLabel(space.name)) ? [projectNote] : [];
  if (main && space.id) rememberProject(group.name, space.id);
  const pending = pendingRenames(spaces());
  const ids = group && !group.tasks ? group.items.map(item => item.space.id) : [space.id];
  if (Object.values(pending).some(item => item.ids.some(id => ids.includes(id)))) throw new Error("A workstream in this project is already being renamed");
  const request = { started: Date.now(), ids, running: true, expires: Date.now() + 300000, changes: changes.map(change => ({ id: change.space.id, name: change.name })) };
  const requestKey = space.id ?? workstreamKey({ space: null, name: space.name, group: space.group, machine: space.machine });
  activeRenames.set(requestKey, request.started);
  setShared("workstreams.renaming", { ...pending, [requestKey]: request });
  let completed = false, startedCommands = false;
  try {
    const changesWithNotes = node && cascade ? [...changes, ...spacelessRenames(node, name, prefix)] : changes;
    const targets = changesWithNotes.map(change => change.space), foreign = foreignNoteAliases(targets);
    const noteChanges = changesWithNotes.flatMap(change => linkedNames(change.space).map(oldName => ({ ...change, space: { ...change.space, name: oldName } })));
    const changesByName = noteChanges.map(change => [change.space.name, linkTo && change.space.id === space.id && (space.id || change.space.name === space.name) ? [] : [change.name]]);
    const owners = new Map(changesWithNotes.map(change => [knownKey(change.space.machine, change.space.name), linkTo && change.space.id === space.id && (space.id || change.space.name === space.name) ? [] : [change.name]]));
    const replacements = noteReplacements(foreign, linkTo ? [...changesByName, [name, []]] : changesByName, owners);
    const selectedReplacements = linkTo ? noteReplacements(foreign, changesByName, owners) : replacements;
    if (permit && !await permit()) throw new Error("Workstream request expired");
    const paths = new Set(await matchedNotes(dirs, [...noteChanges.map(change => change.space.name), ...(linkTo ? [name] : [])], alive));
    for (const note of prefixNotes) paths.add(note.path);
    if (linkTo) paths.add(linkTo);
    ensureActive(alive);
    await transaction(alive, async journal => {
      for (const path of paths) {
        await updateNote(path, text => {
          let updated = editSpaces(text, { replacements: path === linkTo ? selectedReplacements : replacements, ...(linkTo && path === linkTo ? { add: name } : {}) });
          const note = parseNote(path, text, true);
          const expected = prefixNotes.find(item => item.path === path);
          if (expected && note?.type === "project-index" && note.prefix === expected.prefix) updated = editPrefix(updated, name);
          return updated;
        }, journal, alive);
        ensureActive(alive);
      }
      requireForeignNoteAliases(targets, foreign);
      if (node && cascade) requireRenameable(node);
      if (permit && !await permit()) throw new Error("Workstream request expired");
      if (space.withoutSpace) requireSpace(space, notes);
      for (const change of changes) requireSpace(change.space);
      ensureActive(alive);
      const overrides = projectOverrides();
      if (destination && node) {
        const next = { ...overrides };
        for (const member of subtreeSpaces(node)) next[member.id] = destination;
        setShared("workstreams.projects", next);
      } else if (main && !group.projectNote) {
        const next = { ...overrides };
        let changed = false;
        for (const item of group.items) {
          if (typeof next[item.space.id] === "string" && projectLabel(next[item.space.id]) === projectLabel(group.name)) {
            next[item.space.id] = name;
            changed = true;
          }
        }
        if (changed) setShared("workstreams.projects", next);
      }
      const renamed = [];
      try {
        for (const change of changes) { renameSpace(change.space, change.name, !destination && !(main && group.projectNote)); renamed.push(change); startedCommands = true; }
      } catch (error) {
        const failed = [];
        for (const change of renamed.reverse()) {
          try { run("space.rename", { id: change.space.id, name: change.space.name }); }
          catch { failed.push(change.space.name); }
        }
        setShared("workstreams.projects", overrides);
        if (failed.length) throw new Error(`${message(error)}; could not restore workstreams: ${failed.join(", ")}`);
        throw error;
      }
    });
    clearForeignNoteAliases(foreign);
    if (node) request.oldKeys = moveKnown(node, name, destination ?? (main && !group.projectNote ? name : null), cascade, prefix);
    if (main && !destination && !group.projectNote) {
      const archived = archivedWorkstreams(), oldKey = archivedProjectKey(group.name), newKey = archivedProjectKey(name);
      if (archived[oldKey] && oldKey !== newKey) {
        const next = { ...archived, [newKey]: true };
        delete next[oldKey];
        setShared("workstreams.archived", next);
      }
    }
    completed = true;
  } finally {
    const current = shared("workstreams.renaming") ?? {};
    if (current[requestKey]?.started === request.started) {
      const next = { ...current };
      if (!completed && !startedCommands) delete next[requestKey];
      else next[requestKey] = { ...request, running: false, changes: completed ? request.changes : changes.map(change => ({ id: change.space.id, name: change.space.name })), expires: Date.now() + 60000 };
      setShared("workstreams.renaming", next);
    }
    if (activeRenames.get(requestKey) === request.started) activeRenames.delete(requestKey);
  }
}

export async function linkWorkstream(space, selected, dirs, alive = active, notes = []) {
  requireSpace(space, notes);
  const names = linkedNames(space), targets = [space], foreign = foreignNoteAliases(targets), paths = await matchedNotes(dirs, names, alive);
  const replacements = noteReplacements(foreign, names.map(name => [name, []]));
  const selectedReplacements = noteReplacements(foreign, names.filter(name => name !== space.name).map(name => [name, []]));
  ensureActive(alive);
  await transaction(alive, async journal => {
    for (const path of new Set([...paths, selected])) {
      await updateNote(path, text => {
        return editSpaces(text, { replacements: path === selected ? selectedReplacements : replacements, ...(path === selected ? { add: space.name } : {}) });
      }, journal, alive);
      ensureActive(alive);
    }
    requireForeignNoteAliases(targets, foreign);
    requireSpace(space, notes);
    ensureActive(alive);
  });
  clearForeignNoteAliases(foreign);
  clearLinkedNames(space);
}

export async function unlinkWorkstream(space, dirs, alive = active, notes = []) {
  requireSpace(space, notes);
  const names = linkedNames(space), targets = [space], foreign = foreignNoteAliases(targets), paths = await matchedNotes(dirs, names, alive);
  const replacements = noteReplacements(foreign, names.map(name => [name, []]));
  ensureActive(alive);
  await transaction(alive, async journal => {
    for (const path of paths) {
      await updateNote(path, text => editSpaces(text, { replacements }), journal, alive);
    }
    requireForeignNoteAliases(targets, foreign);
    requireSpace(space, notes);
    ensureActive(alive);
  });
  clearForeignNoteAliases(foreign);
  clearLinkedNames(space);
}

export async function renameAndLinkWorkstream(space, name, selected, dirs, alive = active, notes = []) {
  return renameWorkstream(space, name, dirs, alive, notes, null, true, selected);
}

async function openNote(path, root, vault) {
  const base = root.replace(/\/+$/, "") + "/";
  if (!path.startsWith(base)) throw new Error("Note is outside the configured Obsidian vault");
  const file = path.slice(base.length).replace(/\.md$/i, "");
  const result = await exec("open", ["--", `obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(file)}`]);
  if (result.code !== 0) throw new Error((result.stderr || "Couldn't open Obsidian").trim());
}

export async function startPrAgent(pr, repo, space, locations, name, alive = active, project = null, notes = []) {
  if (!validPr(pr)) throw new Error(prDetailsError);
  if (space) requireSpace(space, notes); else requireLocalLayout();
  const location = repoLocation(repo, locations, space);
  if (!location) throw new Error("No checkout of this repository is available on the target machine");
  const result = await exec("git", ["worktree", "list", "--porcelain", "-z"], { cwd: location.root, on: location.machine, timeout: 15000 });
  ensureActive(alive);
  if (result.code !== 0) throw new Error((result.stderr || "Couldn't list Git worktrees").trim());
  if (space) requireSpace(space, notes); else requireLocalLayout();
  const worktree = worktreeFor(result.stdout, pr.headRefName);
  const common = { folder: worktree ?? mainWorktree(result.stdout) ?? location.root, argv: ["omp"], task: agentTask(pr, Boolean(worktree)), focus: true };
  if (space && !space.withoutSpace) run("tab.new", { space: space.id, name: `pr-${pr.number}`, ...common });
  else if (space?.withoutSpace) {
    trackNewWorkstream(space);
    run("space.new", { name: space.name, tab: `pr-${pr.number}`, machine: space.machine ?? "", ...common });
  }
  else {
    const previous = spaces().map(item => item.id);
    run("space.new", { name, tab: `pr-${pr.number}`, machine: "", ...common });
    const key = pullKey(repo, pr.number);
    const pinnedProject = shared("workstreams.prs")?.[key]?.project;
    if (project && typeof pinnedProject === "string" && projectLabel(pinnedProject) === projectLabel(project.name)) {
      const pending = shared("workstreams.pendingPrs") ?? {};
      setShared("workstreams.pendingPrs", { ...pending, [key]: { name, project: pinnedProject, previous, expires: Date.now() + 60000 } });
      reconcilePrPlacements(spaces());
    }
  }
}

// MENU_MAX fits the longest workstream menu (15 items, 4 lines) without scrolling.
const MENU_ROW = 31, MENU_DIVIDER = 9, MENU_MAX = 600;

// Joins the non-empty groups; the first item of each later group draws a line above it.
const sections = (...groups) => groups.filter(group => group.length)
  .flatMap((group, i) => group.map((item, j) => i > 0 && j === 0 ? { ...item, divider: true } : item));

export const menuHeight = items => Math.min(MENU_MAX, items.reduce((sum, item) => sum + MENU_ROW + (item.divider ? MENU_DIVIDER : 0), 0));

export class WorkstreamDialog {
  constructor(p, cx) {
    this.p = p;
    this.view = "menu";
    this.menu = p.menu;
    this.space = p.space;
    this.project = p.project;
    this.at = 0;
    this.busy = false;
    this.closed = false;
    this.scroll = VirtualListScrollHandle.new();
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (p.menu === "rename") this.prompt("rename", cx);
    else if (p.menu === "link") this.pick("note", cx);
    else if (p.menu === "new") this.prompt("new", cx);
    else if (p.menu === "new-project" || p.menu === "new-task") this.prompt(p.menu, cx);
    else if (p.menu === "new-workstream") this.pick("parent", cx);
    else if (p.menu === "prefix") this.pick("prefix", cx);
    else if (p.menu === "move") this.pick("move", cx);
    else if (p.menu === "move-new") this.prompt("project", cx);
    else if (p.menu === "pr-new") this.prompt("pr-new", cx);
    else if (p.menu === "unlink") this.confirm("unlink-confirm");
    else if (p.menu === "close-confirm" || p.menu === "archive-confirm" || p.menu === "delete-confirm" || p.menu === "delete-project-confirm") this.confirm(p.menu);
    else if (p.menu === "pr-space" || p.menu === "pr-project") this.pick(p.menu, cx);
    else if (p.menu === "terminal-pick") this.pick("terminal", cx);
    else if (p.menu === "terminal-destination") this.requestTerminalMove(p.destination.withoutSpace ? { name: p.destination.name, workstream: p.destination } : { space: p.destination, ...p.position }, cx);
  }

  dispose() {
    if (this.closed) return;
    if (this.moveId) cancelTerminalMove(this.moveId, true);
    this.closed = true;
    this.input?.release();
    this.scroll.release();
    if (shared(OVERLAY) === this.p.overlay) setShared(OVERLAY, null);
  }

  close() { this.dispose(); closeOverlay(this.p.overlay); }
  alive = () => !this.closed && (!shared(OVERLAY) || shared(OVERLAY) === this.p.overlay);

  cancel(cx) {
    if (this.view === "terminal-confirm" && this.busy && this.moveId) {
      if (cancelTerminalMove(this.moveId) === "finishing") {
        this.tooLate = true;
        cx.notify();
        return;
      }
      this.moveId = null;
    } else if (this.busy) return;
    this.close();
  }

  menuItems() {
    if (this.menu === "terminal") return [
      ...(this.p.doneTargets?.length ? [{ label: "Mark done", action: "mark-done" }] : []),
      ...(this.p.link ? [{ label: "Copy Herdr link", action: "copy-link" }] : []),
      { label: "Move to workstream…", action: "terminal-pick" },
    ];
    if (this.menu === "add") return [
      { label: "New project…", action: "new-project" },
      { label: "New workstream…", action: "new-workstream" },
      { label: "New task…", action: "new-task" },
    ];
    if (this.menu === "pull") return sections(
      [
        ...((this.p.matches ?? []).length ? this.p.matches.map(match => ({ label: `Go to ${match.label} (${match.space})`, action: `focus:${match.address}` }))
          : [{ label: "Start agent on this PR…", action: "start-pr" }]),
        { label: "Open on GitHub", action: "open-pr" },
      ],
      [
        { label: "Move to workstream…", action: "pr-space" },
        { label: "Move to project…", action: "pr-project" },
        ...(this.p.placement ? [{ label: "Reset placement", action: "pr-reset" }] : []),
      ],
    );
    const markDone = this.p.doneTargets?.length ? [{ label: "Mark done", action: "mark-done" }] : [];
    const archive = { label: this.p.archived ? "Unarchive" : "Archive", action: "archive" };
    // Both menus run the same way down: look, act, edit, put away, delete.
    if (this.menu === "project") return sections(
      [{ label: "See PRs", action: "see-prs" }, ...(this.project.note ? [{ label: "Open note", action: "open-project" }] : [])],
      [...markDone, { label: "New workstream…", action: "new" }],
      this.project.note ? [] : [{ label: "Link to Obsidian note…", action: "link-project" }],
      [archive],
      [{ label: "Delete project…", action: "delete-project" }],
    );
    // Every space row gets the same menu; only a main row adds its project's note actions.
    return sections(
      [
        ...(this.p.goTo ? [{ label: this.p.goTo.label, action: `select:${this.p.goTo.id}` }] : []),
        { label: "See PRs", action: "see-prs" },
        ...(this.p.note || this.p.inheritedNote ? [{ label: "Open note", action: "open-space" }] : []),
        ...(this.project?.note && this.project.note.path !== (this.p.note ?? this.p.inheritedNote)?.path ? [{ label: "Open project note", action: "open-project" }] : []),
      ],
      [...markDone, { label: "New tab", action: "new-tab" }, { label: "New workstream…", action: "new" }],
      [
        { label: "Rename…", action: "rename" },
        { label: "Move to project…", action: "move" },
        ...(this.p.note ? [
          { label: "Change linked note…", action: "link" },
          { label: "Unlink note", action: "unlink" },
        ] : [{ label: "Link to Obsidian note…", action: "link" }]),
        ...(this.project && !this.project.note ? [{ label: "Link project to Obsidian note…", action: "link-project" }] : []),
      ],
      [archive, ...(!this.p.space?.withoutSpace ? [{ label: "Close…", action: "close" }] : [])],
      [
        ...(!this.p.isTask ? [{ label: "Delete workstream…", action: "delete" }] : []),
        ...(this.project && this.p.projectHeader ? [{ label: "Delete project…", action: "delete-project" }] : []),
      ],
    );
  }

  inputFor(value, placeholder, cx, select = false) {
    this.input?.release();
    this.input = InputState.new({ value, placeholder });
    if (value) this.input.set_selected_range({ start: select ? 0 : value.length, end: value.length });
    this.input.on("change", (_e, cx) => { this.at = 0; this.scroll.scroll_to_item(0); cx.notify(); });
    this.input.on("submit", (_e, cx) => this.submit(cx));
    this.input.focus();
    cx.timer.after(100, () => { if (this.alive() && (this.view === "prompt" || this.view === "picker")) this.input.focus(); });
  }

  prompt(kind, cx) {
    this.view = "prompt";
    this.promptKind = kind;
    // A main row's new workstream takes its project prefix; any other space nests under its own name.
    const prefix = this.project ? (this.project.note?.prefix || (this.project.note?.type === "project-index" ? this.project.note.file : this.project.name))
      : kind === "new" ? this.p?.parent ?? null : null;
    const value = kind === "rename" ? this.space.name : kind === "pr-new" ? `${prefix ? `${prefix}: ` : ""}${newWorkstreamName(this.p.pr?.headRefName)}` : (kind === "new" || kind === "terminal-new") && prefix ? `${prefix}: ` : "";
    this.inputFor(value, kind === "project" || kind === "new-project" ? "Project name" : kind === "new-task" ? "Task name" : "Workstream name", cx, kind === "rename");
    cx.notify();
  }

  pick(kind, cx) {
    this.view = "picker";
    this.pickKind = kind;
    this.choices = null;
    this.at = 0;
    this.inputFor("", kind === "pr-space" || kind === "terminal" ? "Find a workstream…" : kind === "move" || kind === "pr-project" ? "Find a project…" : kind === "parent" ? "Find a project or space…" : "Find a note…", cx);
    if (kind === "terminal") {
      const source = terminalSource(this.p.terminal, panes(), spaces());
      const destinations = (this.p.workstreams ?? []).map(item => item.space.withoutSpace ? { ...item, space: { ...item.space, machine: source.machine } } : item);
      const items = availableWorkstreams(destinations, { ...source, space: source.space ?? { id: null } });
      this.choices = [{ label: "New workstream…", group: "", newTerminal: true }, ...items
        .filter(item => !this.p.filterGroup || item.group === this.p.filterGroup)
        .map(item => ({ label: item.main ? `${item.label} (project)` : item.space.name, group: item.group, detail: item.group, space: item.space }))];
      cx.notify();
      return;
    }
    if (kind === "parent") {
      this.choices = [...(this.p.projects ?? []).map(project => ({ label: project.name, detail: "Project", project })),
        ...(this.p.workstreams ?? []).filter(item => !item.main).map(item => ({ label: item.space.name, detail: item.group === "Tasks" ? "Task" : item.group, group: item.group, space: item.space }))];
      cx.notify();
      return;
    }
    if (kind === "pr-space" || kind === "pr-project") {
      this.choices = kind === "pr-space" ? (this.p.workstreams ?? []).map(item => ({ label: item.main ? `${item.label} (project)` : item.space.name, group: item.group, detail: item.group, space: item.space }))
        : (this.p.projects ?? []).map(project => ({ label: project.name, project }));
      cx.notify();
      return;
    }
    if (kind === "move") {
      this.choices = [{ label: "New project…", newProject: true }, { label: "Its own project", own: true }, { label: "No project (Tasks)", tasks: true },
        ...(this.p.projects ?? []).map(project => ({ label: project.name, detail: "Project", project }))];
      if (typeof this.p.currentProject === "string") {
        const index = this.filtered().findIndex(choice => choice.project?.name === this.p.currentProject);
        if (index >= 0) { this.at = index; this.scroll.scroll_to_item(index); }
      }
      cx.notify();
      return;
    }
    cx.spawn(async cx => {
      try {
        const paths = await pathsIn(this.p.dirs, null, this.alive);
        ensureActive(this.alive);
        const prefixes = new Map();
        if (kind === "prefix") {
          const candidates = await pathsIn(this.p.dirs, "^herdr_prefix:", this.alive);
          ensureActive(this.alive);
          let next = 0;
          await Promise.all(Array.from({ length: Math.min(6, candidates.length) }, async () => {
            while (next < candidates.length) {
              const path = candidates[next++];
              try {
                const text = await readTextFile(path);
                ensureActive(this.alive);
                const prefix = parseNote(path, text)?.prefix;
                if (prefix) prefixes.set(path, prefix);
              } catch { ensureActive(this.alive); }
            }
          }));
          ensureActive(this.alive);
        }
        const root = this.p.vaultRoot.replace(/\/+$/, "") + "/";
        this.choices = paths.map(path => {
          const dir = this.p.dirs.find(dir => path.startsWith(dir.replace(/\/+$/, "") + "/"));
          const base = path.startsWith(root) ? root : dir ? dir.replace(/\/+$/, "") + "/" : "";
          const relative = base ? path.slice(base.length) : path;
          const folder = relative.includes("/") ? relative.slice(0, relative.lastIndexOf("/")) : ".";
          const prefix = prefixes.get(path);
          const linked = kind === "note" && path === this.p.note?.path;
          const label = path.split("/").pop().replace(/\.md$/i, "");
          return { label: linked ? `${label} (linked)` : label, detail: prefix ? `${folder} · prefix: ${prefix}` : folder, relative, path };
        });
        if (kind === "note" && this.p.note) {
          const index = this.filtered().findIndex(choice => choice.path === this.p.note.path);
          if (index >= 0) {
            this.at = index;
            this.scroll.scroll_to_item(index);
            cx.timer.after(100, () => {
              if (this.alive() && this.view === "picker" && this.at === index && !this.input.value()) this.scroll.scroll_to_item(index);
            });
          }
        }
      } catch (error) {
        if (!this.alive()) return;
        notify({ title: "Couldn't load notes", body: message(error), level: "error" });
        this.error = message(error);
        this.choices = [];
      }
      if (this.alive()) cx.notify();
    });
    cx.notify();
  }

  filtered() {
    const query = (this.input?.value() ?? "").trim().toLowerCase();
    return (this.choices ?? []).filter(choice => !query || `${choice.label} ${choice.detail ?? ""} ${choice.relative ?? ""} ${choice.space?.name ?? ""} ${choice.project?.note?.prefix ?? ""}`.toLowerCase().includes(query));
  }

  confirm(view) {
    this.input?.blur();
    this.view = view;
    this.handle.focus();
  }

  open(menu, extra = {}) {
    this.close();
    showWorkstreamOverlay({ mod: "workstreams", kind: "dialog", width: 440, height: menu === "delete-project-confirm" ? 260 : menu === "delete-confirm" || menu === "archive-confirm" ? 220 : ["new", "rename", "move-new", "pr-new", "unlink", "close-confirm", "new-project", "new-task"].includes(menu) ? 180 : 500,
      props: { ...this.p, ...extra, overlay: undefined, menu } });
  }

  choose(action, cx) {
    if (action === "mark-done") { markAgentsDone(this.p.doneTargets ?? []); this.close(); return; }
    if (action === "copy-link") { cx.write_to_clipboard(this.p.link); this.close(); return; }
    if (action === "archive") { this.archive(); return; }
    if (action === "terminal-pick" || action === "new-project" || action === "new-workstream" || action === "new-task") { this.open(action); return; }
    if (action === "pr-space" || action === "pr-project") { this.open(action); return; }
    if (action === "pr-reset") { this.placePr(null); return; }
    if (action?.startsWith("focus:")) { this.close(); run("agent.focus", { terminal: action.slice(6) }); return; }
    if (action?.startsWith("select:")) { this.close(); run("space.select", { id: action.slice(7) }); return; }
    if (action === "see-prs") {
      // A main row's menu carries its project: show the whole project, not just its main space.
      setShared("workstreams.prsFilter", { ...(this.project ? { project: this.project.name } : this.space.withoutSpace ? { workstream: workstreamKey({ space: null, name: this.space.name, group: this.space.group, machine: this.space.machine }) } : { space: this.space.id }), reveal: true });
      setShared("workstreams.tab", "prs");
      this.close();
      return;
    }
    if (action === "open-pr") {
      const url = this.p.pr?.url;
      this.close();
      if (/^https:\/\/github\.com\//i.test(url ?? "")) exec("open", ["--", url]).catch(() => {});
      return;
    }
    if (action === "start-pr") {
      if (!validPr(this.p.pr)) { notify({ title: "Couldn't start agent", body: prDetailsError, level: "error" }); return; }
      if (!this.space) this.open("pr-new");
      else this.perform(cx, () => startPrAgent(this.p.pr, this.p.repo, this.space, this.p.locations, null, this.alive, null, this.p.notes));
      return;
    }
    if (action === "unlink") { this.open("unlink"); return; }
    if (action === "delete") { this.open("delete-confirm"); return; }
    if (action === "delete-project") { this.open("delete-project-confirm"); return; }
    if (["new", "rename", "link", "link-project", "move"].includes(action)) {
      this.open({ new: "new", rename: "rename", link: "link", "link-project": "prefix", move: "move" }[action]);
    } else if (action === "new-tab") {
      if (this.space.offline) { notify({ title: "Couldn't open tab", body: "The workstream's machine is offline", level: "error" }); return; }
      this.close();
      if (this.space.withoutSpace) { trackNewWorkstream(this.space); run("space.new", { name: this.space.name, machine: this.space.machine ?? "" }); }
      else run("tab.new", { space: this.space.id });
    } else if (action === "close") {
      const { group, node } = workstreamNode(this.space, this.p.notes ?? []);
      if (node?.children.length) { this.open("close-confirm"); return; }
      if (group && mainItem(group)?.space?.id === this.space.id) rememberProject(group.name, this.space.id);
      this.close(); run("space.close", { id: this.space.id });
    }
    else if (action === "open-project" || action === "open-space") {
      const path = action === "open-project" ? this.project.note.path : (this.p.note ?? this.p.inheritedNote).path;
      this.busy = true;
      cx.spawn(async () => {
        try { await openNote(path, this.p.vaultRoot, this.p.vaultName); }
        catch (error) { notify({ title: "Couldn't open note", body: message(error), level: "error" }); }
        finally { if (!this.closed) this.close(); }
      });
    }
  }

  // Asks first when an agent isn't settled, and asks again when a tab or unsettled agent the question didn't show turns up.
  archive() {
    const closing = this.p.archived ? [] : archiveScope(this.p.archiveKey, this.space, this.project, this.p.archiveGroup, this.p.notes ?? []);
    if (!closing) { notify({ title: "Couldn't archive", body: "The workstream changed since its menu opened; try again", level: "error" }); this.close(); return; }
    if (!this.p.archived && sharedArchiveName(this.p.archiveKey, this.p.archiveGroup, this.p.notes ?? [])) {
      notify({ title: "Couldn't archive", body: "Another project has a workstream with the same name; rename one, then archive", level: "error" }); this.close(); return;
    }
    const busy = unsettledAgents(closing), tabs = tabIds(closing);
    const shown = this.view === "archive-confirm" ? this.p.archiveShown : { busy: [], tabs: null };
    const unseen = (now, before) => now.some(id => !before.includes(id));
    if (unseen(busy, shown.busy) || (shown.tabs && unseen(tabs, shown.tabs))) { this.open("archive-confirm", { archiveShown: { busy, tabs } }); return; }
    archiveRows(this.p.archiveKey, !this.p.archived, this.p.isTask ? this.p.space?.machine ?? null : undefined, closing, this.p.notes ?? []);
    this.close();
  }

  placePr(placement) {
    const saved = shared("workstreams.prs");
    const entries = saved && typeof saved === "object" && !Array.isArray(saved) ? { ...saved } : {};
    const key = pullKey(this.p.repo, this.p.pr.number);
    if (placement) entries[key] = placement;
    else delete entries[key];
    setShared("workstreams.prs", entries);
    this.close();
  }

  writePrefix(path, expected) {
    return transaction(this.alive, journal => updateNote(path, text => {
      const current = parseNote(path, text)?.prefix ?? null;
      if (current !== expected) throw new Error("The note's prefix changed; choose it again");
      return editPrefix(text, this.project.name);
    }, journal, this.alive));
  }

  linkChoice(rename, cx) {
    if (this.busy || !this.alive()) return;
    const { path, suggestion, projectName } = this.pendingLink;
    this.perform(cx, async () => {
      if (rename) await renameAndLinkWorkstream(this.space, suggestion, path, this.p.dirs, this.alive, this.p.notes);
      else await linkWorkstream(this.space, path, this.p.dirs, this.alive, this.p.notes);
      if (this.space.id) rememberProject(projectName, this.space.id);
    });
  }

  moveTo(project, own, cx) {
    if (!this.alive()) return;
    const prefix = project && (project.note?.prefix || (project.note?.type === "project-index" ? project.note.file : project.name));
    const name = this.space.name;
    // Moved into a project, a space becomes `<prefix>: <its last segment>`: a nested one lifts to the top level.
    const split = name.match(/^(.+):\s+(\S.*)$/);
    const leaf = (split?.[2] ?? name).trim();
    const next = prefix ? `${prefix}: ${leaf}` : null;
    const isMain = [prefix, project?.name].some(value => value && projectLabel(value) === projectLabel(name));
    const topLevel = Boolean(split && prefix && projectLabel(split[1]) === projectLabel(prefix));
    const suggestion = !own && next && !isMain && !topLevel ? next : null;
    this.pendingMove = { project, suggestion };
    if (suggestion) { this.confirm("move-confirm"); cx.notify(); }
    else this.moveChoice(false, cx);
  }

  moveChoice(rename, cx) {
    if (this.busy || !this.alive()) return;
    const { project, suggestion } = this.pendingMove;
    if (!rename) {
      const { group, node } = workstreamNode(this.space, this.p.notes ?? []);
      if (!project && this.space.withoutSpace) {
        notify({ title: "Couldn't move workstream", body: "Open a tab in this workstream before moving it to Tasks.", level: "error" }); return;
      }
      if (group && !this.space.withoutSpace && mainItem(group)?.space?.id === this.space.id) rememberProject(group.name, this.space.id);
      const members = node ? subtreeSpaces(node) : this.space.id ? [this.space] : [];
      if (project && members[0]) rememberProject(project.name, members[0].id);
      const overrides = { ...projectOverrides() };
      if (project) {
        for (const member of members) overrides[member.id] = project.name;
        if (node) moveKnown(node, this.space.name, project.name);
      } else {
        overrides[this.space.id] = null;
        const saved = knownWorkstreams(), key = knownKey(this.space.machine, this.space.name);
        if (saved[key]) { const next = { ...saved }; delete next[key]; setShared("workstreams.known", next); }
        const suppressed = taskRoots(), suppressedKey = knownKey(this.space.machine, projectLabel(this.space.name));
        setShared("workstreams.taskRoots", { ...suppressed, [suppressedKey]: true });
      }
      setShared("workstreams.projects", overrides);
      this.close();
      return;
    }
    this.perform(cx, async () => {
      await renameWorkstream(this.space, suggestion, this.p.dirs, this.alive, this.p.notes, project.name);
      if (this.space.id) rememberProject(project.name, this.space.id);
    });
  }

  requestTerminalMove(destination, cx) {
    this.pendingDestination = destination;
    const source = terminalSource(this.p.terminal, panes(), spaces());
    this.confirmedClose = closesWorkstream(source) ? source.space.id : null;
    this.confirm("terminal-confirm");
    cx.notify();
  }

  terminalMove(goThere, cx) {
    if (this.busy || !this.alive()) return;
    this.busy = true;
    this.error = null;
    this.tooLate = false;
    this.moveId = this.p.overlay;
    const destination = this.pendingDestination.workstream ? { ...this.pendingDestination, notes: this.p.notes ?? [] } : this.pendingDestination;
    queueTerminalMove({ id: this.moveId, terminal: this.p.terminal, destination, goThere, confirmedClose: this.confirmedClose });
    try { run("workstreams.execute-terminal-move"); }
    catch (error) {
      cancelTerminalMove(this.moveId);
      this.moveId = null;
      this.busy = false;
      this.error = message(error);
      cx.notify();
      return;
    }
    cx.notify();
    cx.spawn(async cx => {
      while (this.alive() && this.moveId) {
        const status = terminalMoveStatus(this.moveId);
        if (status?.phase === "done" || status?.phase === "failed") {
          cancelTerminalMove(this.moveId);
          this.moveId = null;
          if (status.phase === "done") { this.close(); return; }
          this.busy = false;
          this.tooLate = false;
          this.error = status.error;
          cx.notify();
          return;
        }
        await cx.sleep(100);
      }
    });
  }

  submit(cx) {
    if (this.busy || !this.alive()) return;
    if (this.view === "menu") return this.choose(this.menuItems()[this.at]?.action, cx);
    if (this.view === "close-confirm") {
      const { group } = workstreamNode(this.space, this.p.notes ?? []);
      if (group && mainItem(group)?.space?.id === this.space.id) rememberProject(group.name, this.space.id);
      this.close(); run("space.close", { id: this.space.id, confirmed: true }); return;
    }
    if (this.view === "archive-confirm") { this.archive(); return; }
    if (this.view === "delete-confirm") {
      try { deleteWorkstream(this.space.name, this.space.machine ?? null, this.p.notes ?? []); this.close(); }
      catch (error) { this.error = message(error); cx.notify(); }
      return;
    }
    if (this.view === "delete-project-confirm") {
      this.busy = true;
      this.error = null;
      cx.notify();
      cx.spawn(async cx => {
        try { await deleteProject(this.project.name, this.p.dirs, this.p.notes ?? []); this.close(); }
        catch (error) { this.error = message(error); this.busy = false; cx.notify(); }
      });
      return;
    }
    if (this.view === "confirm") return this.perform(cx, () => this.writePrefix(this.pendingPrefix.path, this.pendingPrefix.old));
    if (this.view === "link-confirm") return this.linkChoice(false, cx);
    if (this.view === "unlink-confirm") return this.perform(cx, () => unlinkWorkstream(this.space, this.p.dirs, this.alive, this.p.notes));
    if (this.view === "move-confirm") return this.moveChoice(false, cx);
    if (this.view === "picker") {
      const list = this.filtered();
      this.at = Math.max(0, Math.min(this.at, list.length - 1));
      const choice = list[this.at];
      if (!choice) return;
      if (this.pickKind === "terminal") {
        if (choice.newTerminal) return this.prompt("terminal-new", cx);
        return this.requestTerminalMove(choice.space.withoutSpace ? { name: choice.space.name, workstream: choice.space } : { space: choice.space }, cx);
      }
      if (this.pickKind === "parent") {
        this.project = choice.project ?? null;
        this.p = { ...this.p, parent: choice.project ? null : choice.space.name, parentGroup: choice.group };
        return this.prompt("new", cx);
      }
      if (this.pickKind === "pr-space") return this.placePr({ space: choice.space.withoutSpace ? workstreamKey({ space: null, name: choice.space.name, group: choice.space.group, machine: choice.space.machine }) : choice.space.id,
        workstream: { name: choice.space.name, group: choice.group, machine: choice.space.machine ?? null } });
      if (this.pickKind === "pr-project") return this.placePr({ project: choice.project.name });
      if (this.pickKind === "move") {
        if (choice.newProject) return this.open("move-new");
        return this.moveTo(choice.own ? { name: this.space.name, note: null } : choice.tasks ? null : choice.project, Boolean(choice.own), cx);
      }
      if (this.pickKind === "prefix") return this.perform(cx, async () => {
        const text = await readTextFile(choice.path);
        ensureActive(this.alive);
        if (text === null) throw new Error("Note not found");
        const old = parseNote(choice.path, text)?.prefix ?? null;
        if (old && old !== this.project.name) {
          this.pendingPrefix = { path: choice.path, old };
          this.confirm("confirm");
          return false;
        }
        await this.writePrefix(choice.path, old);
      });
      return this.perform(cx, async () => {
        const text = await readTextFile(choice.path);
        ensureActive(this.alive);
        if (text === null) throw new Error("Note not found");
        const note = parseNote(choice.path, text, false, true);
        const projects = [...(this.p.notes ?? [])];
        const target = projectTarget(note?.project);
        if (target && !projects.some(item => item.type === "project-index" && projectLabel(item.file) === projectLabel(target))) {
          const candidates = await pathsIn(this.p.dirs, "^type:.*project-index", this.alive);
          ensureActive(this.alive);
          for (const path of candidates) {
            if (projectLabel(path.split("/").pop().replace(/\.md$/i, "")) !== projectLabel(target)) continue;
            try {
              const text = await readTextFile(path);
              ensureActive(this.alive);
              const project = parseNote(path, text, true);
              if (project?.type === "project-index") projects.push(project);
            } catch { ensureActive(this.alive); }
          }
        }
        const suggestion = suggestedSpaceName(this.space.name, note, projects);
        if (suggestion) {
          this.pendingLink = { path: choice.path, suggestion, projectName: note?.type === "project-index" ? note.file : target };
          this.confirm("link-confirm");
          return false;
        }
        await linkWorkstream(this.space, choice.path, this.p.dirs, this.alive, this.p.notes);
      });
    }
    const name = this.input.value().trim();
    if (!name) return;
    if (this.promptKind === "terminal-new") return this.requestTerminalMove({ name }, cx);
    if (this.promptKind === "project") return this.moveTo({ name, note: null }, false, cx);
    if (this.promptKind === "new-project") return this.perform(cx, () => createProject(name, this.p.notes ?? [], this.alive));
    if (this.promptKind === "new-task") return this.perform(cx, () => createWorkstream(name, null, this.alive));
    if (this.promptKind === "pr-new") return this.perform(cx, () => startPrAgent(this.p.pr, this.p.repo, null, this.p.locations, name, this.alive, this.project));
    if (this.promptKind === "rename") return this.perform(cx, () => renameWorkstream(this.space, name, this.p.dirs, this.alive, this.p.notes));
    return this.perform(cx, () => {
      if (this.p.parentGroup) trackNewWorkstream({ name, group: this.p.parentGroup, machine: null });
      return createWorkstream(name, this.project, this.alive);
    });
  }

  perform(cx, work) {
    this.busy = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const done = await work(cx);
        if (!this.alive()) return;
        if (done !== false) { this.close(); return; }
      } catch (error) {
        if (this.alive() || message(error).includes("could not roll back")) notify({ title: "Workstream update failed", body: message(error), level: "error" });
      }
      if (this.alive()) { this.busy = false; cx.notify(); }
    });
  }

  render() {
    const t = theme();
    const list = this.view === "menu" ? this.menuItems() : this.view === "picker" ? this.filtered() : [];
    this.at = Math.max(0, Math.min(this.at, list.length - 1));
    const title = this.view === "prompt" ? (this.promptKind === "rename" ? "Rename workstream" : this.promptKind === "project" || this.promptKind === "new-project" ? "New project" : this.promptKind === "new-task" ? "New task" : "New workstream") : this.pickKind === "parent" ? "New workstream in…" : this.pickKind === "pr-space" || this.pickKind === "terminal" ? "Move to workstream" : this.pickKind === "move" || this.pickKind === "pr-project" ? "Move to project" : this.pickKind === "note" && this.p.note ? "Change linked note" : "Link to Obsidian note";
    const button = (id, label, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .bg(t.raised).text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.hover)).on_click(action).child(label);
    const row = (item, i) => h_flex().id(`workstreams-choice-${i}`).h(MENU_ROW).px(8).gap(8).items_center().rounded(7).cursor_pointer()
      .when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
      .child(div().flex_1().min_w(0).truncate().tooltip(item.relative ?? item.label).child(item.label))
      .when(Boolean(item.detail) && this.pickKind !== "pr-space" && this.pickKind !== "terminal", el => el.child(div().max_w(170).truncate().text_size(11).text_color(t.dim).tooltip(item.detail).child(item.detail)));
    const key = item => item.path ?? (item.space ? item.space.withoutSpace ? workstreamKey({ space: null, name: item.space.name, group: item.space.group, machine: item.space.machine }) : `space:${item.space.id}` : item.project ? `project:${item.project.name}` : item.action ? `action:${item.action}` : item.newTerminal ? "new-terminal" : item.newProject ? "new-project" : item.own ? "own" : "tasks");
    const entries = [], rowIndices = [];
    list.forEach((item, i) => {
      if (this.view === "picker" && (this.pickKind === "pr-space" || this.pickKind === "terminal") && item.group && item.group !== list[i - 1]?.group)
        entries.push({ key: `group:${item.group}`, height: 25, group: item.group });
      if (this.view === "menu" && item.divider) entries.push({ key: `divider:${i}`, height: MENU_DIVIDER, divider: true });
      rowIndices[i] = entries.length;
      entries.push({ key: key(item), height: MENU_ROW, item, index: i });
    });
    return v_flex().id("workstreams-dialog").track_focus(this.handle).w_full().when(this.view !== "menu", el => el.h_full()).min_h(0).p(this.view === "menu" ? 5 : 18).bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { this.cancel(cx); cx.stop_propagation(); return; }
        // The Enter that opened the question must not also answer it.
        if (e.key === "enter" && e.is_held && this.view === "archive-confirm") { cx.stop_propagation(); return; }
        if (e.key === "enter" && (this.view === "menu" || this.view === "confirm" || this.view === "link-confirm" || this.view === "move-confirm" || this.view === "close-confirm" || this.view === "archive-confirm" || this.view === "delete-confirm" || this.view === "delete-project-confirm")) { this.submit(cx); cx.stop_propagation(); return; }
        if (!list.length) return;
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else return;
        this.scroll.scroll_to_item(rowIndices[this.at] ?? 0);
        cx.stop_propagation(); cx.notify();
      })
      .when(this.view === "prompt" || this.view === "picker", el => el.child(div().pb(10).text_size(15).font_semibold().child(title))
        .child(Input.new(this.input).h(36).px(10).rounded(9).border_1().border_color(t.input).bg(t.background).text_color(t.foreground)))
      .when(this.view === "picker" && this.choices === null, el => el.child(div().pt(10).text_color(t.dim).child("Loading notes…")))
      .when(Boolean(this.error) && this.view !== "delete-confirm" && this.view !== "delete-project-confirm", el => el.child(div().pt(10).text_color(t.blocked).child(this.error)))
      .when((this.view === "menu" || this.view === "picker") && entries.length > 0, el => el.child(div().relative().min_h(0)
        .when(this.view === "menu", box => box.h(menuHeight(list)))
        .when(this.view === "picker", box => box.flex_1().max_h(380))
        .child(v_virtual_list("workstreams-choices", entries.length, entries.map(entry => entry.height), i => entries[i].key,
          range => entries.slice(range.start, range.end).map(entry => entry.item ? row(entry.item, entry.index)
            : entry.divider ? div().h(entry.height).py(4).px(7).child(div().h(1).bg(t.border))
            : div().h(entry.height).pt(8).px(8).text_size(11).text_color(t.dim).child(entry.group)))
          .track_scroll(this.scroll).size_full().on_item_click((id, cx) => {
            const entry = entries.find(item => item.key === id);
            if (entry?.index != null) { this.at = entry.index; this.submit(cx); }
          }))
        .child(Scrollbar.vertical("workstreams-choices").absolute().inset_0())))
      .when(this.view === "picker", el => el.child(h_flex().pt(20).gap(8).justify_end().child(button("workstreams-cancel-picker", "Cancel", () => this.close()))))
      .when(this.view === "confirm", el => el.child(div().text_size(15).font_semibold().child("Replace existing prefix?"))
        .child(div().pt(10).child(`This note uses “${this.pendingPrefix.old}”. Replace it with “${this.project.name}”?`))
        .child(h_flex().pt(20).gap(8).justify_end().child(button("workstreams-cancel", "Cancel", () => this.close()))
          .child(button("workstreams-confirm", this.busy ? "Working…" : "Replace", (_e, cx) => this.submit(cx)))))
      .when(this.view === "link-confirm", el => el.child(div().text_size(15).font_semibold().child(`Rename to “${this.pendingLink.suggestion}”?`))
        .child(h_flex().pt(20).gap(8).justify_end().child(button("workstreams-cancel-link", "Cancel", () => this.close()))
          .child(button("workstreams-keep", "Keep name", (_e, cx) => this.linkChoice(false, cx)))
          .child(button("workstreams-rename", "Rename", (_e, cx) => this.linkChoice(true, cx)))))
      .when(this.view === "move-confirm", el => el.child(div().text_size(15).font_semibold().child(`Also rename to “${this.pendingMove.suggestion}”?`))
        .child(h_flex().pt(20).gap(8).justify_end().child(button("workstreams-cancel-move", "Cancel", () => this.close()))
          .child(button("workstreams-keep-move", "Keep name", (_e, cx) => this.moveChoice(false, cx)))
          .child(button("workstreams-rename-move", "Rename", (_e, cx) => this.moveChoice(true, cx)))))
      .when(this.view === "unlink-confirm", el => el.child(div().text_size(15).font_semibold().child(`Unlink from “${this.p.note.file}”?`))
        .child(h_flex().pt(20).gap(8).justify_end().child(button("workstreams-cancel-unlink", "Cancel", () => this.close()))
          .child(button("workstreams-confirm-unlink", this.busy ? "Working…" : "Unlink", (_e, cx) => this.submit(cx)))))
      .when(this.view === "close-confirm", el => el.child(div().text_size(15).font_semibold().child(`Close tabs in “${this.space.name}”?`))
        .child(div().pt(10).child("Workstreams under it will stay."))
        .child(h_flex().pt(20).gap(8).justify_end().child(button("workstreams-cancel-close", "Cancel", () => this.close()))
          .child(button("workstreams-confirm-close", "Close tabs", (_e, cx) => this.submit(cx)))))
      .when(this.view === "archive-confirm", el => {
        const name = this.project && this.p.archiveKey === archivedProjectKey(this.project.name) ? this.project.name : this.space.name;
        // The question shows what it asked about; Archive asks again if anything else turns up.
        const tabs = this.p.archiveShown.tabs.length, busy = this.p.archiveShown.busy.length;
        return el.child(div().text_size(15).font_semibold().child(`Archive “${name}”?`))
          .child(div().pt(10).child(`This closes ${tabs} tab${tabs === 1 ? "" : "s"}; ${busy} agent${busy === 1 ? " is" : "s are"} still working or need${busy === 1 ? "s" : ""} you.`))
          .child(h_flex().pt(20).gap(8).justify_end().child(button("workstreams-cancel-archive", "Cancel", () => this.close()))
            .child(button("workstreams-confirm-archive", "Archive & close tabs", (_e, cx) => this.submit(cx))));
      })
      .when(this.view === "delete-confirm" || this.view === "delete-project-confirm", el => {
        const project = this.view === "delete-project-confirm";
        let members = [], problem = null;
        try {
          if (project) ({ members } = projectSelection(this.project.name, this.p.notes ?? []));
          else ({ members } = deleteSelection(this.space.name, this.space.machine ?? null, this.p.notes ?? []));
          requireDeletable(members);
        } catch (error) { problem = message(error); }
        const error = problem ?? (this.error?.endsWith(offlineSuffix) ? null : this.error);
        const descendants = Math.max(0, new Set(members.map(item => knownKey(item.space?.machine ?? item.machine, workstreamName(item)))).size - (project ? 0 : 1));
        const counts = new Map();
        for (const item of members) {
          const machine = item.space?.machine ?? item.machine ?? null;
          counts.set(machine, (counts.get(machine) ?? 0) + (item.space?.tabs?.length ?? 0));
        }
        const tabCount = (count, machine) => `${count} tab${count === 1 ? "" : "s"}${counts.size > 1 ? ` on ${machine ?? "laptop"}` : ""}`;
        const tabs = [...counts].map(([machine, count]) => tabCount(count, machine));
        const tabSummary = tabs.length > 1 ? `${tabs.slice(0, -1).join(", ")} and ${tabs.at(-1)}` : tabs[0] ?? "0 tabs";
        return el.child(div().text_size(15).font_semibold().child(`Delete “${project ? this.project.name : this.space.name}”?`))
          .when(Boolean(error), box => box.child(div().pt(10).text_color(t.blocked).child(error)))
          .when(!problem, box => box.child(div().pt(10).child(`${project ? "This deletes" : "This also deletes"} ${descendants} workstream${descendants === 1 ? "" : "s"} under it and closes ${tabSummary}.`)))
          .when(project && Boolean(this.project.note), box => box.child(div().pt(10).child(`Unlinks “${this.project.note.file}” from the sidebar (the note stays)`)))
          .child(h_flex().pt(20).gap(8).justify_end().child(button(project ? "workstreams-cancel-delete-project" : "workstreams-cancel-delete", "Cancel", (_e, cx) => this.cancel(cx)))
            .when(!problem, box => box.child(button(project ? "workstreams-confirm-delete-project" : "workstreams-confirm-delete", this.busy ? "Working…" : project ? "Delete project" : "Delete workstream", (_e, cx) => this.submit(cx)))));
      })
      .when(this.view === "terminal-confirm", el => el.child(div().text_size(15).font_semibold().child(`Move to “${this.pendingDestination.space?.name ?? this.pendingDestination.name}”?`))
        .when(Boolean(this.confirmedClose), box => box.child(div().pt(10).child("This is the last pane in its workstream. Moving it will close that workstream.")))
        .when(Boolean(this.tooLate), box => box.child(div().pt(10).text_color(t.dim).child("Too far along to cancel; finishing")))
        .child(h_flex().pt(20).gap(8).justify_end().child(button("workstreams-cancel-terminal", "Cancel", (_e, cx) => this.cancel(cx)))
          .child(button("workstreams-move-terminal", this.busy ? "Moving…" : "Move", (_e, cx) => this.terminalMove(false, cx)))
          .child(button("workstreams-move-terminal-go", "Move & go there", (_e, cx) => this.terminalMove(true, cx)))))
      .when(this.view === "prompt", el => el.child(h_flex().pt(20).gap(8).justify_end()
        .child(button("workstreams-cancel", "Cancel", () => this.close()))
        .child(button("workstreams-save", this.busy ? "Working…" : "Continue", (_e, cx) => this.submit(cx)))));
  }
}
