export function publishedGlance(terminal) {
  const line = terminal?.labels?.["workstreams.glance"];
  return typeof line === "string" ? line.trim().slice(0, 140) : null;
}

// A glance that asks (❓ from the publishers) or reports a park or open asks (the AGENTS.md status
// line `🅿️ parked: … · needs you: 2`) means the agent waits on the person, though Herdr says done or idle.
const NEEDS_YOU = /^(?:❓|🅿)|needs you:\s*[1-9]/iu;
// The urgent tier, above needs you: a glance that opens with 🚨 or ❗, or says "needs you now".
const URGENT = /^(?:🚨|❗)|needs you now/iu;
export function agentStatus(agent, terminal) {
  if (agent.status !== "done" && agent.status !== "idle" && agent.status !== "blocked") return agent.status;
  // The whole label: the 140-character display cut could drop a trailing "needs you: 2".
  const line = String(terminal?.labels?.["workstreams.glance"] ?? "").trim();
  if (URGENT.test(line)) return "urgent";
  return agent.status !== "blocked" && NEEDS_YOU.test(line) ? "blocked" : agent.status;
}

// `since` survives Herdr's done-to-idle-on-focus transition but changes on a new state.
// Include the complete published glance so a new ask in the same state is new too.
export const ackToken = (agent, terminal) => JSON.stringify([agent.since ?? null, String(terminal?.labels?.["workstreams.glance"] ?? "").trim()]);
export const markable = status => status === "urgent" || status === "blocked" || status === "checked" || status === "done";
export function effectiveStatus(agent, terminal, acks) {
  const status = agentStatus(agent, terminal), ack = acks?.[agent.address];
  if (!ack || ack.token !== ackToken(agent, terminal) || status === "working") return status;
  if (ack.kind === "done" && (markable(status) || status === "idle")) return "idle";
  return ack.kind === "checked" && (status === "urgent" || status === "blocked") ? "checked" : status;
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
