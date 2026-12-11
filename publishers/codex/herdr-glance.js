#!/usr/bin/env node
// Twin copies: ~/.claude/hooks/herdr-glance.js and ~/.codex/hooks/herdr-glance.js; keep them identical.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");

function cleanLine(raw) {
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

function fenceChange(raw, fence) {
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

function isThematic(raw) {
  return /^(?:[-*_]\s*){3,}$/.test(raw.trim());
}

function isTableSeparator(raw) {
  let text = raw.trim();
  if (!text.includes("|")) return false;
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|")) text = text.slice(0, -1);
  return text.split("|").every((cell) => /^:?-+:?$/.test(cell.trim()));
}

function truncateLine(line) {
  if (line.length > 160) {
    const suffix = line.match(/\bneeds you:\s*\d+$/i);
    const index = suffix?.index ?? 0;
    if (suffix && index > 0 && /[\s·]/.test(line[index - 1])) {
      const ending = "… · " + suffix[0];
      const prefix = line.slice(0, index).trimEnd().replace(/·$/, "").trimEnd();
      if (ending.length <= 160) return prefix.slice(0, 160 - ending.length).trimEnd() + ending;
    }
    return line.slice(0, 160 - 1) + "…";
  }
  return line;
}

function glanceLine(text) {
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

function questionSuffix(text) {
  for (let i = 0; i < text.length;) {
    const char = String.fromCodePoint(text.codePointAt(i));
    if (/[\s)\]}>'"‘’“”*_]/u.test(char) || emoji.test(char)) { i += char.length; continue; }
    if (/[#0-9]/.test(char)) {
      const keycap = text.slice(i).match(/^[#0-9]\uFE0F?\u20E3/u);
      if (keycap) { i += keycap[0].length; continue; }
    }
    return false;
  }
  return true;
}

function questionSentence(raw) {
  const lastQuestion = raw.lastIndexOf("?");
  if (lastQuestion < 0 || !questionSuffix(raw.slice(lastQuestion + 1))) return undefined;
  let question = lastQuestion;
  let hiddenQuestions;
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

function shortLabel(label) {
  return label.length <= 100 && !/[.!?,;]/.test(label) && label.trim().split(/\s+/).length <= 5;
}

function replyGlance(text) {
  if (typeof text !== "string") return "";
  const lines = text.split(/\r?\n/);
  let fence = "";
  let table = false;
  let inAsks = false;
  let sectionSeen = false;
  let blankAfterItem = false;
  let bulletIndent;
  let first = "";
  let last = "";
  let waiting = "";
  let askCount = 0;
  let firstAsk = "";
  let firstQuestion = "";
  const addAsk = (raw) => {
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

function lastTranscriptReply(path) {
  if (typeof path !== "string" || !path) return "";
  let fd;
  try {
    fd = fs.openSync(path, "r");
    let position = fs.fstatSync(fd).size;
    let remaining = 2 * 1024 * 1024;
    let tail = Buffer.alloc(0);
    const reply = (line) => {
      let record;
      try { record = JSON.parse(line.toString("utf8")); } catch { return null; }
      if (!record || typeof record !== "object") return null;
      const content = record.message?.content;
      if (record.type === "user" && !record.isSidechain &&
          (typeof content === "string" || (Array.isArray(content) && content.some((block) => block?.type === "text")))) return "";
      if (record.type !== "assistant" || record.isSidechain || record.message?.role !== "assistant") return null;
      if (typeof content === "string") return content;
      if (Array.isArray(content)) {
        const text = content.filter((block) => block?.type === "text" && typeof block.text === "string")
          .map((block) => block.text).join("\n");
        if (text) return text;
      }
      return null;
    };
    while (position > 0 && remaining > 0) {
      const size = Math.min(position, remaining, 64 * 1024);
      position -= size;
      remaining -= size;
      const chunk = Buffer.allocUnsafe(size);
      const read = fs.readSync(fd, chunk, 0, size, position);
      const data = Buffer.concat([chunk.subarray(0, read), tail]);
      let end = data.length;
      while (end > 0) {
        const newline = data.lastIndexOf(10, end - 1);
        if (newline === -1) break;
        const text = reply(data.subarray(newline + 1, end));
        if (text !== null) return text;
        end = newline;
      }
      tail = data.subarray(0, end);
    }
    if (position === 0) return reply(tail) ?? "";
  } catch { /* Missing or unreadable transcript. */ }
  finally { if (fd !== undefined) fs.closeSync(fd); }
  return "";
}

function nested(event) {
  if (event.agent_id || process.env.OMPCODE === "1") return true;
  if (process.env.CODEX_THREAD_ID && process.env.CODEX_THREAD_ID !== event.session_id) return true;
  try {
    const rows = execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8", timeout: 2000 });
    const processes = new Map();
    for (const row of rows.split("\n")) {
      const match = row.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
      if (match) processes.set(Number(match[1]), { parent: Number(match[2]), command: match[3] });
    }
    let pid = processes.get(process.pid)?.parent;
    let agents = 0;
    while (pid && processes.has(pid)) {
      const process = processes.get(pid);
      const [executable, script] = process.command.trim().split(/\s+/, 2).map((part) => part.split("/").pop() ?? "");
      if ((/^(pi|omp|claude|codex)$/.test(executable) ||
           (/^(node|nodejs|bun)$/.test(executable) && /^(pi|omp|claude|codex)(?:\.js|\.mjs|\.cjs)?$/.test(script ?? ""))) && ++agents > 1) return true;
      pid = process.parent;
    }
  } catch { return true; }
  return false;
}

function run() {
  const terminal = process.env.HC_TERMINAL_ID;
  if (process.env.HERDR_ENV !== "1" || !terminal) return;
  let event;
  try { event = JSON.parse(fs.readFileSync(0, "utf8")); } catch { return; }
  if (!event || typeof event !== "object" || Array.isArray(event)) return;
  if (nested(event)) return;

  let line;
  switch (event.hook_event_name) {
    case "SessionStart":
    case "UserPromptSubmit":
      line = "";
      break;
    case "PostToolUse":
    case "PostToolUseFailure":
      if (!["AskUserQuestion", "request_user_input"].includes(event.tool_name)) return;
      line = "";
      break;
    case "PreToolUse": {
      if (!["AskUserQuestion", "request_user_input"].includes(event.tool_name)) return;
      const questions = event.tool_input?.questions;
      const question = Array.isArray(questions) ? questions.find((q) => typeof q?.question === "string")?.question : undefined;
      line = glanceLine(`❓ ${question ?? "waiting for input"}`);
      break;
    }
    case "Stop":
      line = replyGlance(event.last_assistant_message || lastTranscriptReply(event.transcript_path));
      break;
    default:
      return;
  }
  try {
    execFileSync(process.env.HC_BIN || "hc", ["label", terminal, `workstreams.glance=${line}`], {
      timeout: 5000, stdio: "ignore",
    });
  } catch { /* Outside a reachable core there is nothing to publish. */ }
}

if (require.main === module) {
  try { run(); } catch { /* Glance must never interrupt the agent. */ }
}
module.exports = { glanceLine, replyGlance, lastTranscriptReply };
