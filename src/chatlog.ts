import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const DATA_DIR = process.env.DATA_DIR ?? ".";
const FILE = `${DATA_DIR}/chatlog.jsonl`;
const KEEP = 5000; // messages kept on disk
const SHOW = Number(process.env.CHATLOG_SHOW ?? 400); // messages given to the model
const MAX_CHARS = 60_000;

type Entry = { chat: string; who: string; text: string; at: number };
let entries: Entry[] = [];
try {
  entries = readFileSync(FILE, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
} catch {}

/** Record a group message (only call for the allowed group). Skips empty text; truncates long messages. */
export function logMessage(chat: string, who: string, text: string) {
  if (process.env.CHATLOG === "false") return;
  const e: Entry = { chat, who: who || "someone", text: text.slice(0, 1000), at: Date.now() };
  entries.push(e);
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    appendFileSync(FILE, JSON.stringify(e) + "\n");
    if (entries.length > KEEP * 1.2) {
      entries = entries.slice(-KEEP);
      writeFileSync(FILE, entries.map((x) => JSON.stringify(x)).join("\n") + "\n");
    }
  } catch (err) { console.error("[chatlog] could not save", err); }
}

/** Prompt section: recent messages from this group only. */
export function chatContext(chat: string): string {
  const mine = entries.filter((e) => e.chat === chat).slice(-SHOW);
  if (!mine.length) return "";
  let out = "";
  for (let i = mine.length - 1; i >= 0 && out.length < MAX_CHARS; i--) {
    const e = mine[i];
    const d = new Date(e.at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    out = `[${d}] ${e.who}: ${e.text}\n` + out;
  }
  return `GROUP CHAT LOG (recent messages in this group, oldest first; use it to answer what was said, decided or planned, and who said it. Don't quote it wholesale):\n${out}`;
}
