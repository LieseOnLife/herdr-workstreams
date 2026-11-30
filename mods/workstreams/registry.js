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

export function parseNote(path, text, includeProjects = false) {
  const lines = (text ?? "").replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return null;
  const end = lines.findIndex((line, i) => i > 0 && line.trim() === "---");
  if (end < 0) return null;
  const note = { path, file: path.split("/").pop().replace(/\.md$/i, ""), spaces: [], links: [] };
  let list = null, opted = false;
  for (const line of lines.slice(1, end)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const item = line.match(/^\s+-\s+(.+)$/);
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
  return opted || (includeProjects && note.type === "project-index") ? note : null;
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
  const next = /^[^\s#][^\r\n]*(?:\r?\n|$)/gm;
  next.lastIndex = header.index + header[0].length;
  const following = next.exec(content);
  return { start, after, end: following ? fm.start + following.index : fm.end, value: header[1], ending: header[2] || fm.eol };
}

function commentOf(value) {
  let quote = null;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (quote === '"' && ch === "\\") { i++; continue; }
    if (quote === "'" && ch === "'" && value[i + 1] === "'") { i++; continue; }
    if (quote && ch === quote) quote = null;
    else if (!quote && (ch === '"' || ch === "'")) quote = ch;
    else if (!quote && ch === "#" && (i === 0 || /\s/.test(value[i - 1]))) {
      let start = i;
      while (start > 0 && /[ \t]/.test(value[start - 1])) start--;
      return [value.slice(0, start), value.slice(start)];
    }
  }
  return [value, ""];
}

export function editSpaces(text, { add, remove, from, to } = {}) {
  const fm = frontmatter(text), field = fieldRange(fm, "herdr_spaces");
  const current = parseNote("note.md", fm.text)?.spaces ?? [];
  let next = current.filter(name => name !== remove).map(name => name === from ? to : name);
  if (add && !next.includes(add)) next.push(add);
  next = [...new Set(next)];
  if (JSON.stringify(current) === JSON.stringify(next)) return text;
  const line = name => `  - ${JSON.stringify(name)}${fm.eol}`;
  if (!field) return fm.text.slice(0, fm.end) + `herdr_spaces:${fm.eol}` + next.map(line).join("") + fm.text.slice(fm.end);
  const [value, headerComment] = commentOf(field.value);
  if (/^[ \t]*[>|]/.test(value)) throw new Error("Cannot edit a block scalar herdr_spaces");
  let block = fm.text.slice(field.after, field.end);
  const inline = value.trim() && !value.trim().startsWith("#");
  if (inline) block = next.map(line).join("") + block;
  else {
    const kept = new Set();
    block = block.replace(/^([ \t]+-[ \t]+)([^\r\n]*)(\r?\n|$)/gm, (raw, indent, body, ending) => {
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
  if (scalar(value) === prefix) return text;
  return fm.text.slice(0, field.start) + `herdr_prefix: ${JSON.stringify(prefix)}${comment}${field.ending}` + fm.text.slice(field.after);
}

function target(link) {
  const match = link?.match(/^\[\[([^\]]+)\]\]$/);
  const name = match ? match[1].split("|")[0].split("#")[0] : link;
  return name?.split("/").pop()?.trim() || null;
}

export function groupSpaces(spaces, notes) {
  const prefixes = new Map();
  const matches = new Map();
  const projects = new Map(notes.filter(note => note.type === "project-index").map(note => [note.file, note]));
  for (const note of notes) {
    if (note.type === "project-index" && note.prefix && !prefixes.has(note.prefix)) prefixes.set(note.prefix, note.file);
    for (const name of note.spaces) if (name && !matches.has(name)) matches.set(name, note);
  }
  const groups = new Map();
  for (const space of spaces) {
    const note = matches.get(space.name);
    const split = space.name.match(/^(.+?):\s+(.+)$/);
    const project = (note?.type === "project-index" ? note.file : target(note?.project))
      || (split ? prefixes.get(split[1]) || split[1] : null);
    const key = project === null ? "\0tasks" : `project:${project}`;
    if (!groups.has(key)) groups.set(key, { name: project ?? "Tasks", tasks: project === null, projectNote: projects.get(project) ?? null, items: [] });
    let label = space.name;
    if (project && label.startsWith(`${project}: `)) label = label.slice(project.length + 2);
    else if (split && (split[1] === project || prefixes.get(split[1]) === project)) label = split[2];
    groups.get(key).items.push({ space, label, note });
  }
  return [...groups.values()].sort((a, b) => Number(a.tasks) - Number(b.tasks) || a.name.localeCompare(b.name));
}
