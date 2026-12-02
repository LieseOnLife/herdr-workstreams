export function publishedGlance(terminal) {
  const line = terminal?.labels?.["workstreams.glance"];
  return typeof line === "string" ? line.trim().slice(0, 140) : null;
}

// An agent whose turn ended on a question is waiting on the person, though Herdr calls it done or idle.
export function agentStatus(agent, terminal) {
  return (agent.status === "done" || agent.status === "idle") && publishedGlance(terminal)?.startsWith("❓") ? "blocked" : agent.status;
}

export function sessionPath(terminal) {
  const path = terminal?.labels?.["omp.session"];
  return typeof path === "string" && path.startsWith("/") && path.endsWith(".jsonl") ? path : null;
}

// The plain screen loses user-prompt styling. Only accept a recap when it is
// the final nonblank conversation line before OMP's input box.
export function screenGlance(screen) {
  const lines = screen.split(/\r?\n/);
  let borders = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!/^\s*─{8,}/.test(lines[i])) continue;
    if (++borders !== 2) continue;
    for (let j = i - 1; j >= 0; j--) {
      if (!lines[j].trim()) continue;
      const match = lines[j].match(/^\s*※\s*recap:\s*(.+)$/i);
      return match ? match[1].trim().slice(0, 140) : "";
    }
  }
  return "";
}

export function sessionGlance(jsonl) {
  const lines = jsonl.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    let entry;
    try { entry = JSON.parse(lines[i]); } catch { continue; }
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message?.role === "user") return "";
    if (message?.role !== "assistant") continue;
    const content = message.content;
    if (typeof content === "string") return content.split(/\r?\n/, 1)[0].trim().slice(0, 140);
    if (!Array.isArray(content)) continue;
    for (let j = content.length - 1; j >= 0; j--) {
      if (content[j]?.type === "text" && typeof content[j].text === "string")
        return content[j].text.split(/\r?\n/, 1)[0].trim().slice(0, 140);
    }
  }
  return "";
}
