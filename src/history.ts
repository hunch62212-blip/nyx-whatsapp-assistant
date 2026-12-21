import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { searchAvailable, tavilySearch } from "./web.js";

const CONTEXT_DIR = process.env.CONTEXT_DIR ?? "context";
const DATA_DIR = process.env.DATA_DIR ?? ".";
const STATE = `${DATA_DIR}/history-state.json`;
const OUT = `${CONTEXT_DIR}/claude-history.md`;
const WEB_OUT = `${CONTEXT_DIR}/web-brief.md`;
const MODEL = () => process.env.GEMINI_MODEL ?? "gemini-3.5-flash-lite";
const MAX_INPUT = 40_000; // chars of new conversation per run

// Only these Claude Code project folders are read (under ~/.claude/projects).
const projects = () => (process.env.HISTORY_PROJECTS ?? "-Users-you-projects").split(",").map((s) => s.trim()).filter(Boolean);

// ---- redaction: never let secrets or personal data reach the summarizer or the bot ----
const SENSITIVE_LINE = /pass(word|wd|code)?|pairing|secret|token|api[ _-]?key|credential|private key|bearer|authorization|ssh-|\.env\b|login|2fa|otp|pin\b/i;
const PATTERNS: RegExp[] = [
  /\b[A-Za-z0-9_-]{24,}\b/g, // long key-like strings (API keys, tokens, hashes)
  /\b[0-9a-f]{20,}\b/gi,
  /[\w.+-]+@[\w-]+\.[\w.-]+/g, // emails
  /\+?\d?[\s.(-]*\d{3}[\s.)-]*\d{3}[\s.-]*\d{4}\b/g, // phone numbers
  /\b\d{1,3}(\.\d{1,3}){3}\b/g, // IP addresses
  /-?\d{1,3}\.\d{4,},\s*-?\d{1,3}\.\d{4,}/g, // coordinates
];

function clean(text: string): string {
  const noTags = text.replace(/<([a-z][\w-]*)[^>]*>[\s\S]*?<\/\1>/gi, " "); // system-reminders, bash-input, pasted_content…
  const lines = noTags.split("\n").filter((l) => !SENSITIVE_LINE.test(l));
  let out = lines.join("\n");
  for (const p of PATTERNS) out = out.replace(p, "[redacted]");
  return out.replace(/\s+/g, " ").trim().slice(0, 600);
}

type Msg = { ts: string; role: string; text: string };

function readNewMessages(since: string): Msg[] {
  const msgs: Msg[] = [];
  for (const proj of projects()) {
    const dir = `${homedir()}/.claude/projects/${proj}`;
    let files: string[] = [];
    try { files = readdirSync(dir).filter((f) => f.endsWith(".jsonl")); } catch { continue; }
    for (const f of files) {
      let raw = "";
      try { if (statSync(`${dir}/${f}`).mtimeMs < new Date(since).getTime()) continue; raw = readFileSync(`${dir}/${f}`, "utf8"); } catch { continue; }
      for (const line of raw.split("\n")) {
        if (!line) continue;
        try {
          const e = JSON.parse(line);
          if ((e.type !== "user" && e.type !== "assistant") || !e.timestamp || e.timestamp <= since) continue;
          const c = e.message?.content;
          const text = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n") : "";
          const cleaned = text ? clean(text) : "";
          if (cleaned.length > 15) msgs.push({ ts: e.timestamp, role: e.type === "user" ? "User" : "Assistant", text: cleaned });
        } catch {}
      }
    }
  }
  return msgs.sort((a, b) => a.ts.localeCompare(b.ts));
}

async function gemini(prompt: string): Promise<string> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY not set");
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL()}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: 2500 } }),
  });
  if (!res.ok) throw new Error(`Gemini ${res.status}`);
  const d: any = await res.json();
  return (d.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("").trim();
}

const readOr = (p: string, d = "") => { try { return readFileSync(p, "utf8"); } catch { return d; } };
const write = (p: string, s: string) => { mkdirSync(CONTEXT_DIR, { recursive: true }); mkdirSync(DATA_DIR, { recursive: true }); writeFileSync(p, s); };

/** Roll new Claude Code conversation into a bounded project summary. */
export async function syncHistory(): Promise<void> {
  const state = JSON.parse(readOr(STATE, "{}"));
  const since: string = state.lastTs ?? "1970-01-01T00:00:00Z";
  const msgs = readNewMessages(since);
  if (!msgs.length) return console.log("[history] nothing new");

  let batch = "", last = since;
  for (const m of msgs) {
    const line = `${m.role}: ${m.text}\n`;
    if (batch.length + line.length > MAX_INPUT) break; // the rest is picked up next hour
    batch += line; last = m.ts;
  }
  const prev = readOr(OUT).replace(/^# .*\n+/, "");
  let summary = await gemini(`You maintain a short knowledge summary of a student team's software project, built from their AI coding sessions. Update the existing summary with the new conversation below.

KEEP: what was built or changed, technical decisions and why, tools and services in use, current status, open tasks and next steps, problems and how they were solved.
NEVER INCLUDE: passwords, tokens, keys, secrets, pairing or verification codes, phone numbers, emails, addresses, IPs, locations, anything about a person's private life, or any "[redacted]" marker. If unsure whether something is private, leave it out.
FORMAT: plain markdown with short headed sections and dashes. Merge and compress old and new facts; drop stale details. Maximum 5000 characters. Output only the summary.

EXISTING SUMMARY:
${prev || "(none yet)"}

NEW CONVERSATION:
${batch}`);
  summary = summary.replace(/`?\[redacted\]`?,?\s*/g, "").replace(/\(\s*\)/g, "");
  if (summary.length < 50) throw new Error("summary came back empty");
  write(OUT, `# Project history (auto-updated from Claude Code sessions, ${new Date().toISOString().slice(0, 16)}Z)\n\n${summary}\n`);
  write(STATE, JSON.stringify({ lastTs: last }));
  console.log(`[history] updated from ${batch.length} chars of new conversation`);
}

/** Hourly web brief on configured topics (needs TAVILY_API_KEY). */
export async function syncWebBrief(): Promise<void> {
  if (!searchAvailable()) return console.log("[web-brief] skipped (no Tavily key or tvly CLI)");
  const topics = (process.env.WEB_TOPICS ?? "club or competition deadlines and announcements").split(";").map((s) => s.trim()).filter(Boolean);
  const found: string[] = [];
  for (const t of topics) found.push(`## ${t}\n${await tavilySearch(t).catch((e) => `(search failed: ${e.message})`)}`);
  const brief = await gemini(`Write a short, factual brief (max 2500 characters, plain markdown, dashes) of the current, useful facts from these search results. Include dates and source sites. Don't invent anything not in the results.\n\n${found.join("\n\n").slice(0, 30_000)}`);
  write(WEB_OUT, `# Web brief (auto-updated ${new Date().toISOString().slice(0, 16)}Z)\n\n${brief}\n`);
  console.log("[web-brief] updated");
}

export function startHistoryScheduler() {
  if (process.env.HISTORY_SYNC !== "true") return;
  const run = async () => {
    await syncHistory().catch((e) => console.error("[history] failed:", e.message));
    await syncWebBrief().catch((e) => console.error("[web-brief] failed:", e.message));
  };
  setTimeout(run, 30_000);
  setInterval(run, 60 * 60 * 1000);
  console.log("[history] hourly sync enabled");
}
