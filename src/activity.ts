import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const DATA_DIR = process.env.DATA_DIR ?? ".";
const FILE = `${DATA_DIR}/activity.json`;
type Act = { app: string; title?: string; idle: number; at: number };
let cur: Act | undefined;
try { cur = JSON.parse(readFileSync(FILE, "utf8")); } catch {}

const clip = (s: string, n: number) => s.replace(/\s+/g, " ").trim().slice(0, n);

/** Store the latest frontmost-app report. Window titles are dropped unless ACTIVITY_TITLES=true. */
export function saveActivity(app: unknown, title: unknown, idle: unknown) {
  if (typeof app !== "string" || !app.trim()) return;
  cur = {
    app: clip(app, 80),
    title: process.env.ACTIVITY_TITLES === "true" && typeof title === "string" && title ? clip(title, 120) : undefined,
    idle: Number.isFinite(Number(idle)) ? Math.max(0, Math.round(Number(idle))) : 0,
    at: Date.now(),
  };
  try { mkdirSync(DATA_DIR, { recursive: true }); writeFileSync(FILE, JSON.stringify(cur)); } catch {}
}

const dur = (s: number) => (s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);

/** Prompt section. Only give this to authorized askers. */
export function activityContext(): string {
  if (!cur) return "MAC ACTIVITY: no data yet (the activity reporter on the owner's Mac is not running).";
  const age = Math.round((Date.now() - cur.at) / 1000);
  const stale = age > 300;
  return [
    "MAC ACTIVITY (the owner's MacBook; only the front app and idle time are known, never screen contents):",
    `- front app: ${cur.app}${cur.title ? ` — "${cur.title}"` : ""}`,
    `- idle (no keyboard/mouse): ${dur(cur.idle)}${cur.idle > 300 ? " (probably away from the keyboard)" : ""}`,
    `- reported ${dur(age)} ago${stale ? " (STALE: the Mac may be asleep or the reporter stopped; say you're not sure)" : ""}`,
    "Describe this plainly. Don't guess what he is doing beyond what the app name implies.",
  ].join("\n");
}
