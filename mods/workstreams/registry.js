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

export function parseNote(path, text) {
  const lines = (text ?? "").replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return null;
  const end = lines.findIndex((line, i) => i > 0 && line.trim() === "---");
  if (end < 0) return null;
  const note = { file: path.split("/").pop().replace(/\.md$/i, ""), spaces: [], links: [] };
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
  return opted ? note : null;
}

function target(link) {
  const match = link?.match(/^\[\[([^\]]+)\]\]$/);
  const name = match ? match[1].split("|")[0].split("#")[0] : link;
  return name?.split("/").pop()?.trim() || null;
}

export function groupSpaces(spaces, notes) {
  const prefixes = new Map();
  const matches = new Map();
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
    if (!groups.has(key)) groups.set(key, { name: project ?? "Tasks", tasks: project === null, items: [] });
    let label = space.name;
    if (project && label.startsWith(`${project}: `)) label = label.slice(project.length + 2);
    else if (split && (split[1] === project || prefixes.get(split[1]) === project)) label = split[2];
    groups.get(key).items.push({ space, label, note });
  }
  return [...groups.values()].sort((a, b) => Number(a.tasks) - Number(b.tasks) || a.name.localeCompare(b.name));
}
