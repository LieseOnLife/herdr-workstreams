// Only the frontmatter fields used by this mod are needed; note bodies are never parsed.
function scalar(value) {
  value = value.trim();
  if (value.startsWith('"')) {
    const match = value.match(/^"(?:\\.|[^"\\])*"/);
    if (match) {
      try { return JSON.parse(match[0]); } catch { return match[0].slice(1, -1); }
    }
  }
  if (value.startsWith("'")) {
    const match = value.match(/^'(?:''|[^'])*'/);
    if (match) return match[0].slice(1, -1).replace(/''/g, "'");
  }
  return value.replace(/(?:^|\s+)#.*$/, "").trim();
}

function values(value) {
  value = value.trim();
  if (!value.startsWith("[")) {
    const item = scalar(value);
    return item ? [item] : [];
  }
  const out = [];
  let start = 1, quote = null, started = false;
  for (let i = 1; i < value.length; i++) {
    const ch = value[i];
    if (quote === '"' && ch === "\\") { i++; continue; }
    if (quote === "'" && ch === "'" && value[i + 1] === "'") { i++; continue; }
    if (quote && ch === quote) quote = null;
    else if (!quote && (ch === '"' || ch === "'") && !started) { quote = ch; started = true; }
    else if (!quote && (ch === "," || ch === "]")) {
      const item = scalar(value.slice(start, i));
      if (item) out.push(item);
      if (ch === "]") break;
      start = i + 1;
      started = false;
    } else if (!quote && !/\s/.test(ch)) started = true;
  }
  return out;
}

export function parseNote(path, text, includeProjects = false, includeUnlinked = false) {
  const lines = (text ?? "").replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return null;
  const end = lines.findIndex((line, i) => i > 0 && line.trim() === "---");
  if (end < 0) return null;
  const note = { path, file: path.split("/").pop().replace(/\.md$/i, ""), spaces: [], links: [] };
  let list = null, opted = false;
  for (const line of lines.slice(1, end)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const item = line.match(/^\s*-\s+(.+)$/);
    if (item && list) {
      const value = scalar(item[1]);
      if (value) note[list].push(value);
      continue;
    }
    if (/^\s/.test(line)) continue;
    list = null;
    const field = line.match(/^([\w-]+):(?:\s*(.*))?$/);
    if (!field) continue;
    const key = field[1], value = field[2] ?? "";
    if (["project", "type", "link"].includes(key)) note[key] = scalar(value);
    else if (key === "herdr_spaces" || key === "herdr_links") {
      opted = true;
      list = key === "herdr_spaces" ? "spaces" : "links";
      note[list].push(...values(value));
    } else if (key === "herdr_prefix" || key === "herdr_openspec") {
      opted = true;
      note[key === "herdr_prefix" ? "prefix" : "openspec"] = scalar(value);
    }
  }
  return opted || includeUnlinked || (includeProjects && note.type === "project-index") ? note : null;
}

function frontmatter(text) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const opening = text.match(/^\uFEFF?---[ \t]*(?:\r\n|\n)/);
  if (!opening) {
    if (/^\uFEFF?---(?:[ \t]*(?:$|\r))/m.test(text.split(/\r?\n/, 1)[0])) throw new Error("Incomplete frontmatter");
    const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
    return { text: `${bom}---${eol}---${eol}${text.slice(bom.length)}`, eol, start: bom.length + 3 + eol.length, end: bom.length + 3 + eol.length };
  }
  const closing = /^---[ \t]*(?:\r\n|\n|$)/gm;
  closing.lastIndex = opening[0].length;
  const match = closing.exec(text);
  if (!match) throw new Error("Incomplete frontmatter");
  return { text, eol, start: opening[0].length, end: match.index };
}

function fieldRange(fm, key) {
  const content = fm.text.slice(fm.start, fm.end);
  const header = new RegExp(`^${key}:([^\\r\\n]*)(\\r?\\n|$)`, "m").exec(content);
  if (!header) return null;
  const start = fm.start + header.index, after = start + header[0].length;
  const next = /^(?!(?:#|-[ \t]+))\S[^\r\n]*(?:\r?\n|$)/gm;
  next.lastIndex = header.index + header[0].length;
  const following = next.exec(content);
  return { start, after, end: following ? fm.start + following.index : fm.end, value: header[1], ending: header[2] || fm.eol };
}

function commentOf(value) {
  let quote = null, started = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (quote === '"' && ch === "\\") { i++; continue; }
    if (quote === "'" && ch === "'" && value[i + 1] === "'") { i++; continue; }
    if (quote && ch === quote) quote = null;
    else if (!quote && (ch === '"' || ch === "'") && !started) { quote = ch; started = true; }
    else if (!quote && ch === "#" && (i === 0 || /\s/.test(value[i - 1]))) {
      let start = i;
      while (start > 0 && /[ \t]/.test(value[start - 1])) start--;
      return [value.slice(0, start), value.slice(start)];
    } else if (!quote && (ch === "[" || ch === ",")) started = false;
    else if (!quote && !/\s/.test(ch)) started = true;
  }
  return [value, ""];
}

function inlineClosed(value) {
  let quote = null, started = false;
  for (let i = 1; i < value.length; i++) {
    const ch = value[i];
    if (quote === '"' && ch === "\\") { i++; continue; }
    if (quote === "'" && ch === "'" && value[i + 1] === "'") { i++; continue; }
    if (quote && ch === quote) quote = null;
    else if (!quote && (ch === '"' || ch === "'") && !started) { quote = ch; started = true; }
    else if (!quote && ch === "]") return true;
    else if (!quote && ch === ",") started = false;
    else if (!quote && !/\s/.test(ch)) started = true;
  }
  return false;
}

export function editSpaces(text, { add, remove, from, to, replacements } = {}) {
  const fm = frontmatter(text), field = fieldRange(fm, "herdr_spaces");
  if (field) {
    const [value] = commentOf(field.value);
    const trimmed = value.trim();
    if (/^[>|]/.test(trimmed)) throw new Error("Cannot edit a block scalar herdr_spaces");
    if (trimmed.startsWith("[") && !inlineClosed(trimmed)) throw new Error("Cannot edit multiline inline herdr_spaces");
    const block = fm.text.slice(field.after, field.end);
    if (trimmed && /^(?:[ \t]+(?!#|\s)|-[ \t]+)/m.test(block)) throw new Error("Cannot edit multiline herdr_spaces");
    if (!trimmed && (/^[ \t]+(?!(?:#|\s|-[ \t]+))/m.test(block) || /^[ \t]*-[ \t]+[>|]/m.test(block)))
      throw new Error("Cannot edit multiline herdr_spaces");
  }
  const current = parseNote("note.md", fm.text)?.spaces ?? [];
  const replace = name => replacements?.has(name) ? replacements.get(name) : name === remove ? [] : [name === from ? to : name];
  let next = current.flatMap(replace);
  if (add && !next.includes(add)) next.push(add);
  next = [...new Set(next)];
  if (JSON.stringify(current) === JSON.stringify(next)) return text;
  const indent = field && fm.text.slice(field.after, field.end).match(/^([ \t]*)-[ \t]+/m)?.[1];
  const line = name => `${indent ?? "  "}- ${JSON.stringify(name)}${fm.eol}`;
  if (!field) return fm.text.slice(0, fm.end) + `herdr_spaces:${fm.eol}` + next.map(line).join("") + fm.text.slice(fm.end);
  const [value, headerComment] = commentOf(field.value);
  let block = fm.text.slice(field.after, field.end);
  const inline = value.trim() && !value.trim().startsWith("#");
  if (inline) block = next.map(line).join("") + block;
  else {
    const kept = new Set();
    block = block.replace(/^([ \t]*-[ \t]+)([^\r\n]*)(\r?\n|$)/gm, (raw, indent, body, ending) => {
      const [item, comment] = commentOf(body);
      const old = scalar(item), names = replace(old).filter(name => next.includes(name) && !kept.has(name));
      for (const name of names) kept.add(name);
      if (!names.length) return comment ? indent.replace(/-[ \t]+$/, "") + comment.trimStart() + ending : "";
      return names.map((name, index) => name === old && index === 0 ? raw : `${indent}${JSON.stringify(name)}${index === 0 ? comment : ""}${ending}`).join("");
    });
    for (const name of next) if (!kept.has(name)) block += line(name);
  }
  const header = inline ? `herdr_spaces:${headerComment}${field.ending}` : fm.text.slice(field.start, field.after);
  return fm.text.slice(0, field.start) + header + block + fm.text.slice(field.end);
}

export function editPrefix(text, prefix) {
  const fm = frontmatter(text), field = fieldRange(fm, "herdr_prefix");
  if (!field) return fm.text.slice(0, fm.end) + `herdr_prefix: ${JSON.stringify(prefix)}${fm.eol}` + fm.text.slice(fm.end);
  const [value, comment] = commentOf(field.value);
  if (/^[ \t]*[>|]/.test(value) || /^(?:[ \t]+(?!#|\s)|-[ \t]+)/m.test(fm.text.slice(field.after, field.end))) throw new Error("Cannot edit multiline herdr_prefix");
  if (scalar(value) === prefix) return text;
  return fm.text.slice(0, field.start) + `herdr_prefix: ${JSON.stringify(prefix)}${comment}${field.ending}` + fm.text.slice(field.after);
}

// Remove the sidebar's project associations without rewriting the rest of the note.
export function unlinkProjectNote(text) {
  let result = text;
  for (const key of ["herdr_spaces", "herdr_prefix", "herdr_links"]) {
    const fm = frontmatter(result), field = fieldRange(fm, key);
    if (!field) continue;
    const comments = (fm.text.slice(field.after, field.end).match(/[^\n]*(?:\n|$)/g) ?? []).filter(line => /^[ \t]*(?:#[^\r\n]*)?(?:\r?\n|$)$/.test(line)).join("");
    result = fm.text.slice(0, field.start) + comments + fm.text.slice(field.end);
  }
  return result;
}

export function projectTarget(link) {
  const match = link?.match(/^\[\[([^\]]+)\]\]$/);
  const name = match ? match[1].split("|")[0].split("#")[0] : link;
  return name?.split("/").pop()?.trim() || null;
}

// Same leading-emoji rule as Herdr's mods/sheet-side/spaces.js.
export const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;
export const projectLabel = name => name.replace(EMOJI, "").trim() || name.trim();

// "π ⢰ 🐄 HERDR: Fix X" -> "π ⢰ 🐄 Fix X": an all-caps tag before an agent title's first words
// repeats the space it sits in. Keep in sync with stripTag in mods/workstreams-tabs/main.js.
export const stripTitleTag = title => title.replace(/^((?:π|[^\p{L}\p{N}])*)\p{Lu}[\p{Lu}\p{N}_-]{1,15}:\s+(?=\S)/u, "$1");

// A Markdown link the agent-link mod opens: "[Review #415 (ws/t19)](herdr://agent/ws/t19)".
// Keep in sync with agentLink in mods/workstreams-menu/items.js.
export const agentLink = (label, address) => `[${label.replace(/[\\[\]]/g, "\\$&")} (${address})](herdr://agent/${address})`;

export function suggestedSpaceName(name, note, notes) {
  const target = projectTarget(note?.project);
  const project = note?.type === "project-index" ? note : target && notes.find(item => item.type === "project-index" && projectLabel(item.file) === projectLabel(target));
  if (!project) return null;
  return suggestedPrefixName(name, project.prefix || project.file);
}

export function suggestedPrefixName(name, prefix) {
  if (!prefix || name.startsWith(`${prefix}: `)) return null;
  return `${prefix}: ${name.replace(/^.+?:\s+/, "")}`;
}

// Groups are snapshots: their trees can be shared by all consumers of that snapshot.
const groupTrees = new WeakMap();
const preference = (machine, live, real) => (live ? 4 : real ? 2 : 0) + (machine == null ? 1 : 0);

export function groupSpaces(spaces, notes, overrides = {}, promoted = {}, known = {}, suppressed = {}) {
  const prefixes = new Map(), matches = new Map(), projects = new Map();
  for (const note of notes) if (note.type === "project-index") {
    const key = projectLabel(note.file), existing = projects.get(key);
    if (!existing || (!EMOJI.test(existing.file) && EMOJI.test(note.file))) projects.set(key, note);
  }
  for (const note of notes) {
    if (note.prefix && !prefixes.has(projectLabel(note.prefix))) {
      const name = note.type === "project-index" ? note.file : projectTarget(note.project) || note.prefix;
      prefixes.set(projectLabel(note.prefix), name);
      if (!projects.has(projectLabel(name))) projects.set(projectLabel(name), note);
    }
    for (const name of note.spaces) if (name && !matches.has(name)) matches.set(name, note);
  }
  for (const note of notes) {
    if (note.type !== "project-index") continue;
    const prefix = projectLabel(note.file);
    if (prefix && !prefixes.has(prefix)) prefixes.set(prefix, note.file);
  }
  // External renames retain the old frontmatter names until the link is edited.
  const aliases = new Map(), aliasNotes = new Map();
  for (const record of Object.values(known)) {
    const key = knownKey(record?.machine, record?.name);
    for (const name of record?.noteNames ?? []) {
      aliases.set(knownKey(record.machine, name), key);
      if (!aliasNotes.has(key) && matches.has(name)) aliasNotes.set(key, matches.get(name));
    }
  }
  const noteFor = (name, machine) => {
    const key = knownKey(machine, name), owner = aliases.get(key);
    return ((!owner || owner === key) && matches.get(name)) || aliasNotes.get(key) || null;
  };
  for (const space of spaces) {
    const prefix = space.name.match(/^(.+?):\s+(.+)$/)?.[1];
    if (prefix && !prefixes.has(projectLabel(prefix))) prefixes.set(projectLabel(prefix), prefix);
  }
  for (const project of Object.values(overrides)) {
    if (typeof project === "string" && !prefixes.has(projectLabel(project))) prefixes.set(projectLabel(project), project);
  }
  const groups = new Map();
  for (const space of spaces) {
    const note = noteFor(space.name, space.machine);
    const split = space.name.match(/^(.+?):\s+(.+)$/);
    const noteProject = note?.type === "project-index" ? note.file : projectTarget(note?.project);
    const overridden = Object.prototype.hasOwnProperty.call(overrides, space.id);
    const project = overridden ? overrides[space.id] : known[knownKey(space.machine, space.name)]?.project ?? (noteProject || (split ? prefixes.get(projectLabel(split[1])) || split[1] : prefixes.get(projectLabel(space.name)) || null));
    const normalized = project === null ? null : projectLabel(project);
    const key = normalized === null ? "\0tasks" : `project:${normalized}`;
    const projectNote = projects.get(normalized) ?? null;
    const matchesPrefix = split && normalized !== null && projectLabel(prefixes.get(projectLabel(split[1])) || split[1]) === normalized;
    const noteName = projectNote?.type === "project-index" ? projectNote.file : null;
    const memberName = split && projectLabel(split[1]) === normalized ? split[1] : project;
    const display = noteName && EMOJI.test(noteName) ? noteName : project && EMOJI.test(project) ? project : memberName && EMOJI.test(memberName) ? memberName : noteName || project;
    if (!groups.has(key)) groups.set(key, { name: display ?? "Tasks", tasks: normalized === null, projectNote, prefix: projectNote?.prefix || (matchesPrefix ? split[1] : null), explicit: false, items: [], matches });
    const group = groups.get(key);
    if (noteName && EMOJI.test(noteName)) group.name = noteName;
    else if (!EMOJI.test(group.name) && display && EMOJI.test(display)) group.name = display;
    if (!group.projectNote && projectNote) group.projectNote = projectNote;
    if (!group.prefix && matchesPrefix) group.prefix = split[1];
    if (overridden || noteProject || projectNote || known[knownKey(space.machine, space.name)]) group.explicit = true;
    const label = matchesPrefix ? split[2] : space.name;
    group.items.push({ space, label, note, moved: overridden && Boolean(noteProject) && (project === null || normalized !== projectLabel(noteProject)) });
  }
  const result = [], tasks = groups.get("\0tasks") ?? { name: "Tasks", tasks: true, projectNote: null, items: [] };
  for (const group of groups.values()) {
    if (group.tasks) continue;
    if (!group.explicit && group.items.length === 1 && !/:\s+.*:\s+/.test(group.items[0].space.name) && !Object.prototype.hasOwnProperty.call(promoted, projectLabel(group.name))) {
      const item = group.items[0];
      tasks.items.push({ ...item, label: item.space.name });
    } else result.push(group);
  }
  if (tasks.items.length) {
    const indices = new Map(spaces.map((space, index) => [space.id, index]));
    tasks.items.sort((a, b) => indices.get(a.space.id) - indices.get(b.space.id));
    result.push(tasks);
  }
  // When a live rename collides with a real remembered row, keep both identities but
  // show the live space at its actual name, not again at its deferred old key.
  const liveById = new Map(spaces.map(space => [knownKey(space.machine, space.id), space]));
  const hiddenRenames = new Set(), hiddenAliases = new Map(), collisions = new Set();
  for (const [key, saved] of Object.entries(known)) {
    const space = saved?.spaceId && liveById.get(knownKey(saved.machine, saved.spaceId));
    if (!space || space.name === saved.name) continue;
    const destination = knownKey(saved.machine, space.name), occupied = known[destination];
    if (!occupied?.hadSpace && !occupied?.spaceId) continue;
    const other = occupied.spaceId && liveById.get(knownKey(occupied.machine, occupied.spaceId));
    if (other && other.name !== occupied.name) continue;
    hiddenRenames.add(key);
    collisions.add(destination);
    if (!hiddenAliases.has(destination)) hiddenAliases.set(destination, []);
    hiddenAliases.get(destination).push({ key, owner: destination });
  }
  const byProject = new Map(result.filter(group => !group.tasks).map(group => [projectLabel(group.name), group]));
  for (const [identity, saved] of Object.entries(known)) {
    if (hiddenRenames.has(identity) || !saved || typeof saved.name !== "string" || typeof saved.project !== "string") continue;
    const key = projectLabel(saved.project);
    let group = byProject.get(key);
    if (!group) {
      const projectNote = projects.get(key) ?? null;
      group = { name: projectNote?.file ?? saved.project, tasks: false, projectNote, prefix: projectNote?.prefix ?? null, explicit: true, items: [], matches };
      byProject.set(key, group);
      result.push(group);
    }
    (group.known ??= []).push(saved);
  }
  const taskRoots = new Set([...Object.keys(suppressed), ...tasks.items.filter(item => overrides[item.space.id] === null).map(item => knownKey(item.space.machine, projectLabel(item.space.name)))]);
  for (const group of result) if (!group.tasks) {
    group.collidingKnownKeys = collisions;
    group.hiddenRenameAliases = group.items.flatMap(item => hiddenAliases.get(knownKey(item.space.machine, item.space.name)) ?? []);
    group.noteFor = noteFor;
    group.taskRoots = taskRoots;
    const preferred = new Map(), live = new Set();
    const consider = (name, machine, isLive, isReal = false) => {
      machine ??= null;
      const score = preference(machine, isLive, isReal), existing = preferred.get(name);
      if (!existing || score > existing.score) preferred.set(name, { machine, score });
    };
    for (const item of group.items) {
      const { name, machine } = item.space;
      live.add(knownKey(machine, name));
      consider(name, machine, true);
    }
    for (const saved of group.known ?? []) consider(saved.name, saved.machine, false, saved.spaceId || saved.hadSpace);
    group.known = (group.known ?? []).filter(saved => {
      const key = knownKey(saved.machine, saved.name), owner = preferred.get(saved.name);
      if (!saved.spaceId && !saved.hadSpace && !live.has(key) && owner.machine !== (saved.machine ?? null)) {
        (group.mergedKnownKeys ??= []).push({ key, owner: knownKey(owner.machine, saved.name) });
        return false;
      }
      if (!group.rememberedMain && [group.prefix, group.name].some(name => name && projectLabel(name) === projectLabel(saved.name))) {
        group.rememberedMain = { space: null, name: saved.name, group: group.name, label: saved.name, note: noteFor(saved.name, saved.machine), machine: saved.machine ?? null };
      }
      return true;
    });
  }
  const owners = new Map();
  for (const group of result) {
    const record = matches.size ? node => {
      const name = workstreamName(node.item);
      if (!matches.has(name)) return;
      let owner = owners.get(name);
      if (!owner) { owner = { group, ambiguous: false, derived: [] }; owners.set(name, owner); }
      else if (owner.group !== group) owner.ambiguous = true;
      if (!node.item.space) owner.derived.push(node);
    } : null;
    groupTrees.set(group, spaceTree(group, record));
  }
  for (const owner of owners.values()) if (owner.ambiguous) for (const node of owner.derived) node.item.note = null;
  return sortGroups(result, spaces);
}

// Projects use their main space as their position, or their first member if they have no main.
export function sortGroups(groups, spaces) {
  const indices = new Map(spaces.map((space, index) => [space.id, index]));
  const position = group => indices.get((mainItem(group)?.space ?? group.items[0]?.space)?.id) ?? Infinity;
  return groups.sort((a, b) => position(a) - position(b) || a.name.localeCompare(b.name));
}

// space.move calls that make `block` (ids, in order) one contiguous run next to `target`'s anchor,
// the space the sidebar sorts that row by: just before the run of `target`'s ids that ends at the
// anchor, or just after the run that starts there. Other spaces keep their order, so no other
// top-level row changes place.
export function blockMoves(order, block, target, place, anchor = target[0]) {
  const working = [...order], members = new Set(target), moves = [];
  let previous = null;
  for (const id of block) {
    const was = working.indexOf(id);
    if (was < 0) continue;
    working.splice(was, 1);
    let at;
    if (previous !== null) at = working.indexOf(previous) + 1;
    else {
      at = working.indexOf(anchor);
      if (at < 0) return [];
      if (place === "before") while (at > 0 && members.has(working[at - 1])) at--;
      else { while (at + 1 < working.length && members.has(working[at + 1])) at++; at++; }
    }
    working.splice(at, 0, id);
    if (at !== was) moves.push({ id, index: at + 1 });
    previous = id;
  }
  return moves;
}

// The prefix may differ from the note's display name, including its emoji.
export function mainItem(group) {
  if (group.tasks) return null;
  const names = [group.prefix, group.name].filter(Boolean).map(projectLabel);
  let first = null;
  for (const item of group.items) if (names.includes(projectLabel(item.space.name))) {
    if (item.space.machine == null) return item;
    first ??= item;
  }
  return first ?? group.rememberedMain ?? null;
}

export function promotions(groups) {
  return groups.flatMap(group => !group.tasks && group.items.length && !mainItem(group) && !spaceTree(group).some(function missing(node) { return !node.item.space || node.children.some(missing); })
    ? [{ space: group.items[0].space, name: group.projectNote?.prefix || group.prefix || projectLabel(group.name) }]
    : []);
}

export const knownKey = (machine, name) => JSON.stringify([machine ?? null, name]);
export const workstreamName = item => item.space?.name ?? item.name;
export const workstreamKey = item => item.space ? `space:${item.space.id}` : `workstream:${JSON.stringify(item.machine == null ? [projectLabel(item.group ?? ""), item.name] : [projectLabel(item.group ?? ""), item.name, item.machine])}`;

export function spaceTree(group, record = null) {
  const cached = groupTrees.get(group);
  if (cached) return cached;
  if (group.tasks) return group.items.map(item => { const node = { item, children: [] }; record?.(node); return node; });
  const main = mainItem(group), nodes = new Map(), preferred = new Map(), exact = new Set(), ordered = [];
  const nodeKey = (machine, name) => knownKey(machine, projectLabel(name));
  const prefer = (node, saved = null) => {
    const item = node.item, name = projectLabel(workstreamName(item)), machine = item.space?.machine ?? item.machine ?? null;
    const score = preference(machine, item.space, saved?.spaceId || saved?.hadSpace), existing = preferred.get(name);
    if (!existing || score > existing.score) preferred.set(name, { node, score });
  };
  for (const item of group.items) {
    const key = nodeKey(item.space.machine, item.space.name);
    exact.add(knownKey(item.space.machine, item.space.name));
    if (!nodes.has(key)) nodes.set(key, { item, children: [], position: ordered.length });
    ordered.push(nodes.get(key).item === item ? nodes.get(key) : { item, children: [], position: ordered.length });
    prefer(ordered[ordered.length - 1]);
  }
  for (const saved of group.known ?? []) {
    const key = nodeKey(saved.machine, saved.name), identity = knownKey(saved.machine, saved.name);
    if (exact.has(identity) && !group.collidingKnownKeys?.has(identity)) continue;
    exact.add(identity);
    const item = group.rememberedMain && knownKey(group.rememberedMain.machine, group.rememberedMain.name) === identity
      ? group.rememberedMain : { space: null, name: saved.name, group: group.name, label: saved.name, note: group.noteFor ? group.noteFor(saved.name, saved.machine) : group.matches?.get(saved.name) ?? null, machine: saved.machine ?? null };
    const node = { item, children: [], position: ordered.length };
    if (!nodes.has(key)) nodes.set(key, node);
    ordered.push(node);
    prefer(node, saved);
  }
  for (let index = 0; index < ordered.length; index++) {
    const source = ordered[index].item, name = workstreamName(source), machine = source.space?.machine ?? source.machine ?? null, separators = /:\s+/g;
    let separator;
    while ((separator = separators.exec(name))) {
      const ancestor = name.slice(0, separator.index), key = nodeKey(machine, ancestor);
      if (preferred.has(projectLabel(ancestor)) || group.taskRoots?.has(key) || !/:\s+/.test(ancestor) || [group.prefix, group.name].some(project => project && projectLabel(project) === projectLabel(ancestor))) continue;
      const item = { space: null, name: ancestor, group: group.name, label: ancestor, note: group.noteFor ? group.noteFor(ancestor, machine) : group.matches?.get(ancestor) ?? null, machine };
      const node = { item, children: [], position: index };
      nodes.set(key, node);
      prefer(node);
      ordered.push(node);
    }
  }
  const root = main && nodes.get(nodeKey(main.space?.machine ?? main.machine, workstreamName(main))), roots = root ? [root] : [];
  ordered.sort((a, b) => a.position - b.position);
  for (const node of ordered) {
    if (node === root) { record?.(node); continue; }
    const name = workstreamName(node.item), split = name.match(/^(.*):\s+(.+)$/);
    const machine = node.item.space?.machine ?? node.item.machine ?? null;
    const parent = split ? nodes.get(nodeKey(machine, split[1])) ?? preferred.get(projectLabel(split[1]))?.node : null;
    if (split && !parent && [group.prefix, group.name].some(project => project && projectLabel(project) === projectLabel(split[1]))) node.item = { ...node.item, label: split[2] };
    if (parent && parent !== node) {
      node.item = { ...node.item, label: split[2] };
      parent.children.push(node);
    } else if (root) root.children.push(node);
    else roots.push(node);
    record?.(node);
  }
  return roots;
}

// Fold keys as stored in `workstreams.collapsed` / `workstreams.expanded`.
export function foldKeys(value) {
  return new Set((Array.isArray(value) ? value : []).filter(key => typeof key === "string")
    .map(key => key.startsWith("space:") || key.startsWith("workstream:") || key === "\u0000tasks" ? key : projectLabel(key)));
}

// Opening `key` records it in `expanded`. Folding a row that starts open records it in `collapsed`;
// folding one that starts folded (a leaf) just forgets it, so a child added later still shows.
export function foldChange(collapsed, expanded, key, fold, defaultClosed = false) {
  const c = new Set(collapsed), e = new Set(expanded);
  if (!fold) { c.delete(key); e.add(key); }
  else { e.delete(key); if (defaultClosed) c.delete(key); else c.add(key); }
  return { collapsed: [...c], expanded: [...e] };
}

// A row with child spaces starts open; a leaf starts folded (only its title and a lone agent
// show) until it is opened. Only rows with children hide spaces, so sidebar order is unchanged.
export function treeOrder(group, folded, expanded = new Set()) {
  const order = [];
  const visit = (node, depth, hidden, parent, inheritedNote) => {
    const key = depth === 0 && !group.tasks ? projectLabel(group.name) : workstreamKey(node.item);
    const closed = folded.has(key) || (node.children.length === 0 && !expanded.has(key));
    const note = node.item.note ?? inheritedNote;
    order.push({ ...node, depth, hidden, parent, closed, inheritedNote });
    for (const child of node.children) visit(child, depth + 1, hidden || closed, node, note);
  };
  const hasMain = !group.tasks && Boolean(mainItem(group));
  for (const node of spaceTree(group)) visit(node, group.tasks || hasMain ? 0 : 1, !group.tasks && !hasMain && folded.has(projectLabel(group.name)), null, group.tasks ? null : group.projectNote);
  return order;
}

export const STATUS_RANK = { idle: 1, working: 2, done: 3, checked: 4, blocked: 5, urgent: 6 };
export function treeStatus(node, bySpace, descendants = false) {
  let best = null;
  const all = descendants || !node.item.space?.tabs?.length;
  const visit = current => {
    for (const agent of bySpace.get(current.item.space?.id) ?? []) {
      if ((STATUS_RANK[agent.status] ?? 0) > (STATUS_RANK[best] ?? 0)) best = agent.status;
    }
    if (all) for (const child of current.children) visit(child);
  };
  visit(node);
  return best;
}

// Rename a whole named subtree; non-prefix members retain their own names.
export function subtreeRenames(node, name, prefix = workstreamName(node.item)) {
  const changes = [], prefixes = new Set([prefix, workstreamName(node.item)].map(projectLabel));
  const visit = current => {
    const space = current.item.space;
    if (!space) { for (const child of current.children) visit(child); return; }
    if (current === node) changes.push({ space, name });
    else {
      const separators = /:\s+/g;
      let separator;
      while ((separator = separators.exec(space.name))) {
        if (prefixes.has(projectLabel(space.name.slice(0, separator.index)))) {
          changes.push({ space, name: name + space.name.slice(separator.index) });
          break;
        }
      }
    }
    for (const child of current.children) visit(child);
  };
  visit(node);
  return changes.filter(change => change.name !== change.space.name);
}

export function reparentName(source, target, parent, sourceGroup = source.group, targetGroup = target.group) {
  if (source === target || (source.id && source.id === target.id) || (parent && (parent.id ? parent.id === target.id : target.withoutSpace && workstreamKey({ space: null, name: parent.name, group: parent.group, machine: parent.machine }) === workstreamKey({ space: null, name: target.name, group: target.group, machine: target.machine })))) return null;
  const last = source.name.split(/:\s+/).pop();
  const name = `${target.name}: ${last}`;
  return name === source.name && projectLabel(sourceGroup ?? "") === projectLabel(targetGroup ?? "") ? null : name;
}

// The space `delta` steps from `current` in sidebar order, wrapping and skipping spaces
// hidden in collapsed groups; null when no other space is visible.
export function adjacentSpace(order, current, delta) {
  const n = order.length, start = order.findIndex(entry => entry.id === current);
  for (let step = 1; step <= n; step++) {
    const i = start === -1 ? (delta > 0 ? step - 1 : n - step) : ((start + delta * step) % n + n) % n;
    if (!order[i].hidden && order[i].id !== current) return order[i].id;
  }
  return null;
}

export function registryEventMatches(dir, path) {
  const base = dir.replace(/\/+$/, "") || "/";
  if (path === base) return true;
  const prefix = base === "/" ? "/" : `${base}/`;
  if (!path.startsWith(prefix) || !/\.md$/i.test(path)) return false;
  return !path.slice(prefix.length).split("/").some(part => part.startsWith("."));
}
