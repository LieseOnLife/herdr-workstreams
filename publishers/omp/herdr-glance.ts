// Publishes this OMP session's latest message as a herdr-core terminal label, so the Herdr
// app's workstreams sidebar can show it under the agent:
//   workstreams.glance = first meaningful line of the last assistant reply (or the open question)
//   omp.session        = the session file
// Runs only in the root interactive session of a terminal Herdr's core started (HC_TERMINAL_ID).
import { execFile } from "node:child_process";
import path from "node:path";

const terminal = process.env.HC_TERMINAL_ID;
const nested = process.env.OMPCODE === "1";
const hc = process.env.HC_BIN || "hc";
const MAX = 160;

type Handler = (event: unknown, ctx: unknown) => void;
interface ExtensionApi { on(event: string, handler: Handler): void }

const field = (value: unknown, key: string): unknown =>
  value && typeof value === "object" && key in value ? (value as Record<string, unknown>)[key] : undefined;

function cleanLine(raw: string): string {
  let line = raw
    .replace(/^\s*(?:#{1,6}\s+|>\s*(?:\[![^\]]*\]\s*)?|[-*+]\s+|\d+[.)]\s+|\|)/, "")
    .replace(/\*\*|__|`/g, "");
  if (line.includes("](")) {
    let result = "";
    let from = 0;
    let scan = 0;
    while (true) {
      const open = line.indexOf("[", scan);
      if (open < 0) break;
      const end = line.indexOf("]", open + 1);
      if (end < 0) break;
      if (end === open + 1 || line[end + 1] !== "(") { scan = end + 1; continue; }
      const close = line.indexOf(")", end + 2);
      if (close < 0) break;
      result += line.slice(from, open) + line.slice(open + 1, end);
      from = close + 1;
      scan = from;
    }
    line = result + line.slice(from);
  }
  return line.replace(/\s+/g, " ").trim();
}

function fenceChange(raw: string, fence: string): string | undefined {
  const text = raw.trimStart();
  const char = text[0];
  if (char !== "`" && char !== "~") return undefined;
  let count = 1;
  while (text[count] === char) count += 1;
  if (count < 3) return undefined;
  const tail = text.slice(count);
  if (fence) return char === fence[0] && count >= fence.length && !tail.trim() ? "" : undefined;
  if (char === "`" && tail.includes("`")) return undefined;
  return text.slice(0, count);
}

function isThematic(raw: string): boolean {
  return /^(?:[-*_]\s*){3,}$/.test(raw.trim());
}

function isTableSeparator(raw: string): boolean {
  let text = raw.trim();
  if (!text.includes("|")) return false;
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|")) text = text.slice(0, -1);
  return text.split("|").every((cell) => /^:?-+:?$/.test(cell.trim()));
}

function truncateLine(line: string): string {
  if (line.length > MAX) {
    const suffix = line.match(/\bneeds you:\s*\d+$/i);
    const index = suffix?.index ?? 0;
    if (suffix && index > 0 && /[\s·]/.test(line[index - 1])) {
      const ending = "… · " + suffix[0];
      const prefix = line.slice(0, index).trimEnd().replace(/·$/, "").trimEnd();
      if (ending.length <= MAX) return prefix.slice(0, MAX - ending.length).trimEnd() + ending;
    }
    return line.slice(0, MAX - 1) + "…";
  }
  return line;
}

export function glanceLine(text: unknown): string {
  if (typeof text !== "string") return "";
  let fence = "";
  for (const raw of text.split(/\r?\n/)) {
    const change = fenceChange(raw, fence);
    if (change !== undefined) { fence = change; continue; }
    if (fence || isThematic(raw)) continue;
    const line = cleanLine(raw);
    if (!line || /^[-|:\s]+$/.test(line) || line.startsWith("<")) continue;
    return truncateLine(line);
  }
  return "";
}

const asksHeading = /\b(?:needs? you\b|waiting on you\b|decisions?\s+(?:needed|for you|from you)\b|questions? for you\b|your (?:call|input|decision)\b)/i;
const waitingPhrase = /\b(?:once|when|after) you (?:confirm|approve|give the go|say go|decide|reply)\b|\bwaiting (?:on|for) (?:you|your)\b|\b(?:i )?needs? your (?:call|decision|input|approval|go-ahead)\b/i;
const sentenceStart = /^.*(?<!\b(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|e\.g|i\.e))(?<!\b[A-Z])[.!?][)"'‘’“”*_]*\s+(?=[a-z])/iu;
const questionMark = /\?(?=$|[\s)\]}>'"‘’“”*_]|\p{Extended_Pictographic}|\p{Emoji_Presentation})/u;
const emoji = /[\p{Extended_Pictographic}\p{Emoji_Presentation}\u200D\uFE0E\uFE0F\u20E3\u{1F3FB}-\u{1F3FF}]/u;

function questionSuffix(text: string): boolean {
  for (let i = 0; i < text.length;) {
    const char = String.fromCodePoint(text.codePointAt(i)!);
    if (/[\s)\]}>'"‘’“”*_]/u.test(char) || emoji.test(char)) { i += char.length; continue; }
    if (/[#0-9]/.test(char)) {
      const keycap = text.slice(i).match(/^[#0-9]\uFE0F?\u20E3/u);
      if (keycap) { i += keycap[0].length; continue; }
    }
    return false;
  }
  return true;
}

function questionSentence(raw: string): string | undefined {
  const lastQuestion = raw.lastIndexOf("?");
  if (lastQuestion < 0 || !questionSuffix(raw.slice(lastQuestion + 1))) return undefined;
  let question = lastQuestion;
  let hiddenQuestions: Set<number> | undefined;
  if (/[`"'“‘(\\]/.test(raw.slice(0, lastQuestion))) {
    let quote = "";
    let depth = 0;
    let code = 0;
    question = -1;
    for (let i = 0; i < raw.length; i += 1) {
      const char = raw[i];
      if (!code && char === "\\") {
        if (raw[i + 1] === "?") (hiddenQuestions ??= new Set()).add(i + 1);
        i += 1;
        continue;
      }
      if (char === "`") {
        let end = i + 1;
        while (raw[end] === "`") end += 1;
        const count = end - i;
        if (!code) code = count;
        else if (code === count) code = 0;
        i = end - 1;
        continue;
      }
      if (char === "?" && (code || quote || depth)) (hiddenQuestions ??= new Set()).add(i);
      if (code) continue;
      // A letter before ' makes it an apostrophe, not an opening quote (users' list); inside a quote,
      // only a letter on both sides (What's) keeps it from closing the quote.
      const apostrophe = (char === "'" || char === "’") && i > 0 && /[\p{L}\p{N}]/u.test(raw[i - 1]);
      const contraction = apostrophe && /[\p{L}\p{N}]/u.test(raw[i + 1] ?? "");
      if (quote) { if (char === quote && !contraction) quote = ""; continue; }
      if (char === "(") { depth += 1; continue; }
      if (char === ")") { if (depth) depth -= 1; continue; }
      if (!apostrophe && (char === '"' || char === "'" || char === "“" || char === "‘")) {
        quote = char === "“" ? "”" : char === "‘" ? "’" : char;
        continue;
      }
      if (char === "?" && depth === 0 && questionMark.test(raw.slice(i, i + 3))) question = i;
    }
  }
  if (question < 0 || !questionSuffix(raw.slice(question + 1))) return undefined;
  const prefix = cleanLine(raw.slice(0, question + 1));
  const maskedPrefix = hiddenQuestions
    ? cleanLine(raw.slice(0, question + 1).replace(/\?/g, (mark, index) => hiddenQuestions?.has(index) ? "\uE000" : mark))
    : prefix;
  const masked = maskedPrefix.replace(/\?(?!$|[\s)\]}>'"‘’“”*_]|\p{Extended_Pictographic}|\p{Emoji_Presentation})/gu, "\uE000");
  let sentence = "";
  let sentenceMask = "";
  for (const part of new Intl.Segmenter("en", { granularity: "sentence" }).segment(masked)) {
    const segment = prefix.slice(part.index, part.index + part.segment.length);
    if (/(?:\b(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|e\.g|i\.e)|\b[A-Z])\.\s*$/i.test(sentence)) {
      sentence += segment;
      sentenceMask += part.segment;
    } else {
      sentence = segment;
      sentenceMask = part.segment;
    }
  }
  const suffix = raw.slice(question + 1).replace(/\*\*|__|`/g, "");
  const start = sentenceMask.match(sentenceStart)?.[0].length ?? 0;
  return sentence.slice(start).trim() + suffix;
}

function shortLabel(label: string): boolean {
  return label.length <= 100 && !/[.!?,;]/.test(label) && label.trim().split(/\s+/).length <= 5;
}

export function replyGlance(text: unknown): string {
  if (typeof text !== "string") return "";
  const lines = text.split(/\r?\n/);
  let fence = "";
  let table = false;
  let inAsks = false;
  let sectionSeen = false;
  let blankAfterItem = false;
  let bulletIndent: number | undefined;
  let first = "";
  let last = "";
  let waiting = "";
  let askCount = 0;
  let firstAsk = "";
  let firstQuestion = "";
  const addAsk = (raw: string) => {
    const item = cleanLine(raw);
    if (!item || /^(?:nothing|none|n\/a)\b/i.test(item)) return;
    askCount += 1;
    if (!firstAsk) firstAsk = item;
    if (!firstQuestion) {
      const match = questionMark.exec(item);
      if (match) firstQuestion = item.slice(0, match.index + 1);
    }
  };
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const change = fenceChange(raw, fence);
    if (change !== undefined) { fence = change; table = false; continue; }
    if (fence) continue;
    if (table && raw.includes("|")) continue;
    table = false;
    if (raw.includes("|") && isTableSeparator(lines[i + 1] ?? "")) { table = true; continue; }
    if (/^\s*\|/.test(raw) || /^\s*>/.test(raw)) continue;
    if (isThematic(raw)) { inAsks = false; continue; }
    const trimmed = raw.trim();
    if (!trimmed) { if (sectionSeen) blankAfterItem = true; continue; }
    const line = cleanLine(raw);
    if (!line || /^[-|:\s]+$/.test(line) || line.startsWith("<")) continue;
    const bullet = raw.match(/^([ \t]*)(?:[-*+]|\d+[.)])\s+(\S.*)$/);
    let heading = "";
    let inline = "";
    if (!bullet) {
      const markdown = trimmed.match(/^#{1,6}\s+(.+)$/);
      if (markdown) {
        heading = markdown[1].trim();
        let end = heading.length;
        while (end > 0 && heading[end - 1] === "#") end -= 1;
        if (end < heading.length && end > 0 && /\s/.test(heading[end - 1])) heading = heading.slice(0, end).trimEnd();
      } else if (trimmed.startsWith("**")) {
        const end = trimmed.indexOf("**", 2);
        if (end > 2) {
          const label = trimmed.slice(2, end).trim();
          const rest = trimmed.slice(end + 2).trim();
          if (!rest) heading = label;
          else if (label.endsWith(":") && /\s/.test(trimmed[end + 2])) { heading = label.slice(0, -1); inline = rest; }
          else if (rest.startsWith(":") && (rest.length === 1 || /\s/.test(rest[1]))) { heading = label; inline = rest.slice(1).trim(); }
        }
      } else {
        const colon = trimmed.indexOf(":");
        if (colon > 0 && (colon === trimmed.length - 1 || /\s/.test(trimmed[colon + 1]))) {
          const label = trimmed.slice(0, colon).trim();
          if (shortLabel(label)) { heading = label; inline = trimmed.slice(colon + 1).trim(); }
        }
      }
    }
    const headingText = heading ? cleanLine(heading) : "";
    const retrospective = /^(?:per|based on|following|after|from|regarding)\b/i.test(headingText);
    const headingIsAsks = !retrospective && asksHeading.test(headingText);
    if (heading && inline && inAsks && !headingIsAsks && !retrospective && !blankAfterItem) {
      addAsk(raw);
      sectionSeen = true;
    } else if (heading) {
      inAsks = headingIsAsks;
      sectionSeen = false;
      bulletIndent = undefined;
      if (inline) { if (inAsks) addAsk(inline); inAsks = false; }
    } else if (inAsks && bullet) {
      const indent = bullet[1].length;
      if (bulletIndent === undefined) bulletIndent = indent;
      if (indent <= bulletIndent) addAsk(raw);
      sectionSeen = true;
    } else if (inAsks) {
      if (!sectionSeen) addAsk(raw);
      inAsks = false;
    }
    if (!waiting && waitingPhrase.test(line)) {
      for (const part of new Intl.Segmenter("en", { granularity: "sentence" }).segment(line)) {
        const match = waitingPhrase.exec(part.segment);
        const conditional = match && /^(?:once|when|after)\b/i.test(match[0]);
        const pending = /\b(?:i['’]ll|i will|we['’]ll|we will|i can|we can|ready|happy to|paused|let me know|waiting)\b|^\s*will\b/i.test(part.segment);
        // Negation counts only in the clause right before the phrase: "I haven't pushed yet — I'll push once you confirm" still waits.
        const clause = part.segment.slice(0, match?.index ?? 0).split(/[,;:—–]|\s-\s|\b(?:so|and|but)\b/i).pop() ?? "";
        if (match && (!conditional || pending) && !/\b(?:nothing|none|neither|never|no longer|not|no|\w+n['’]t)\b/i.test(clause)) {
          waiting = part.segment.replace(sentenceStart, "").trim();
          break;
        }
      }
    }
    blankAfterItem = false;
    if (!first) first = line;
    last = raw;
  }
  const question = questionSentence(last);
  if (question) return glanceLine("❓ " + question);
  if (/\bneeds you:\s*\d+\b/i.test(first)) return truncateLine(first);
  if (askCount) return glanceLine("❓ " + (askCount > 1 ? askCount + " asks: " : "") + (firstQuestion || firstAsk));
  if (waiting) return glanceLine("❓ " + waiting);
  return truncateLine(first);
}

export function lastReplyText(messages: unknown): string {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message: unknown = messages[i];
    if (field(message, "role") !== "assistant") continue;
    const content = field(message, "content");
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) continue;
    const texts = content
      .filter((block: unknown) => field(block, "type") === "text" && typeof field(block, "text") === "string")
      .map((block: unknown) => field(block, "text") as string);
    if (texts.length) return texts.join("\n");
  }
  return "";
}

export function askLine(args: unknown): string {
  const questions = field(args, "questions");
  const first = Array.isArray(questions)
    ? questions.map((q: unknown) => field(q, "question")).find((q): q is string => typeof q === "string")
    : undefined;
  return glanceLine(`❓ ${first ?? "waiting for input"}`);
}

export default function (pi: ExtensionApi) {
  if (!terminal || nested) return;
  let root = false;
  let last: string | undefined;
  let sessionFile: string | undefined;

  // Latest-wins, one hc call in flight: a slow core never piles up writes or stalls a turn.
  let pending = new Map<string, string>();
  let inFlight = false;
  const drain = () => {
    if (pending.size === 0) { inFlight = false; return; }
    const pairs = [...pending].map(([key, value]) => `${key}=${value}`);
    pending = new Map();
    inFlight = true;
    execFile(hc, ["label", terminal, ...pairs], { timeout: 5000 }, drain);
  };
  const label = (key: string, value: string) => {
    pending.set(key, value);
    if (!inFlight) drain();
  };

  const activate = (ctx: unknown): boolean => {
    if (field(ctx, "hasUI") !== true) return false;
    root = true;
    const manager = field(ctx, "sessionManager");
    const getFile = field(manager, "getSessionFile");
    const file: unknown = typeof getFile === "function" ? getFile.call(manager) : undefined;
    const next = typeof file === "string" && path.isAbsolute(file) ? file : undefined;
    if (next !== sessionFile) {
      sessionFile = next;
      label("omp.session", next ?? "");
    }
    return true;
  };

  const publish = (line: string) => {
    if (line === last) return;
    last = line;
    label("workstreams.glance", line);
  };

  pi.on("session_start", (_event, ctx) => {
    if (!activate(ctx)) return;
    last = undefined;
    publish("");
  });
  pi.on("session_switch", (_event, ctx) => {
    if (!activate(ctx)) return;
    last = undefined;
    publish("");
  });
  pi.on("agent_start", (_event, ctx) => { if (root || activate(ctx)) publish(""); });
  pi.on("tool_execution_start", (event, ctx) => {
    if (field(event, "toolName") !== "ask" || (!root && !activate(ctx))) return;
    publish(askLine(field(event, "args")));
  });
  pi.on("tool_execution_end", (event) => {
    if (root && field(event, "toolName") === "ask") publish("");
  });
  pi.on("agent_end", (event, ctx) => {
    if ((!root && !activate(ctx)) || field(event, "willContinue") === true) return;
    publish(replyGlance(lastReplyText(field(event, "messages"))));
  });
}
