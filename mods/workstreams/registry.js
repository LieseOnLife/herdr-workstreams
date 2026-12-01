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

export function editSpaces(text, { add, remove, from, to } = {}) {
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
  let next = current.filter(name => name !== remove).map(name => name === from ? to : name);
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
      const old = scalar(item), name = old === from ? to : old;
      if (!next.includes(name) || kept.has(name)) return comment ? indent.replace(/-[ \t]+$/, "") + comment.trimStart() + ending : "";
      kept.add(name);
      return name === old ? raw : `${indent}${JSON.stringify(name)}${comment}${ending}`;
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

export function projectTarget(link) {
  const match = link?.match(/^\[\[([^\]]+)\]\]$/);
  const name = match ? match[1].split("|")[0].split("#")[0] : link;
  return name?.split("/").pop()?.trim() || null;
}

const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;
export const projectLabel = name => name.replace(EMOJI, "").trim() || name.trim();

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

export function groupSpaces(spaces, notes, overrides = {}) {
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
  const groups = new Map();
  for (const space of spaces) {
    const note = matches.get(space.name);
    const split = space.name.match(/^(.+?):\s+(.+)$/);
    const noteProject = note?.type === "project-index" ? note.file : projectTarget(note?.project);
    const overridden = Object.prototype.hasOwnProperty.call(overrides, space.id);
    const project = overridden ? overrides[space.id] : noteProject || (split ? prefixes.get(projectLabel(split[1])) || split[1] : null);
    const normalized = project === null ? null : projectLabel(project);
    const key = normalized === null ? "\0tasks" : `project:${normalized}`;
    const projectNote = projects.get(normalized) ?? null;
    const noteName = projectNote?.type === "project-index" ? projectNote.file : null;
    const memberName = split && projectLabel(split[1]) === normalized ? split[1] : project;
    const display = noteName && EMOJI.test(noteName) ? noteName : project && EMOJI.test(project) ? project : memberName && EMOJI.test(memberName) ? memberName : noteName || project;
    if (!groups.has(key)) groups.set(key, { name: display ?? "Tasks", tasks: normalized === null, projectNote, items: [] });
    const group = groups.get(key);
    if (noteName && EMOJI.test(noteName)) group.name = noteName;
    else if (!EMOJI.test(group.name) && display && EMOJI.test(display)) group.name = display;
    if (!group.projectNote && projectNote) group.projectNote = projectNote;
    let label = space.name;
    if (split && normalized !== null && projectLabel(prefixes.get(projectLabel(split[1])) || split[1]) === normalized) label = split[2];
    group.items.push({ space, label, note, moved: overridden && Boolean(noteProject) && (project === null || normalized !== projectLabel(noteProject)) });
  }
  return [...groups.values()].sort((a, b) => Number(a.tasks) - Number(b.tasks) || a.name.localeCompare(b.name));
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
