/**
 * Food log nag. The phone reports the meal times SnapCalorie saved (POST /food); until a meal is there, Nyx keeps
 * nagging by WhatsApp, phone push and out loud on the Mac. On purpose there is no command that stops it, and no
 * model tool touches it: only a real log entry does. It rests at night and starts over each day.
 * It never comments on how much he ate.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

export const MEALS = [ // due: when the nagging starts; from: a log after this counts for the meal
  { name: "breakfast", from: "05:00", due: "10:00" },
  { name: "lunch", from: "11:00", due: "14:00" },
  { name: "dinner", from: "16:30", due: "20:30" },
];
const QUIET_FROM = "22:30", QUIET_TO = "07:30";
export const EVERY_MS = 20 * 60_000;

const at = (now: number, hhmm: string) => { const d = new Date(now); const [h, m] = hhmm.split(":").map(Number); d.setHours(h, m, 0, 0); return d.getTime(); };
export const quiet = (now: number) => now >= at(now, QUIET_FROM) || now < at(now, QUIET_TO);
export const owed = (now: number, logs: number[]) =>
  MEALS.filter((m) => now >= at(now, m.due) && !logs.some((t) => t >= at(now, m.from) && t <= now + 10 * 60_000)).map((m) => m.name);

const FILE = `${process.env.DATA_DIR ?? "."}/food.json`;
let logs: number[] = [], reportedAt = 0;
try { const d = JSON.parse(readFileSync(FILE, "utf8")); logs = d.logs ?? []; reportedAt = d.reportedAt ?? 0; } catch {}

/** The phone's report: the meal times now in the log. It replaces what was there, so a deleted entry stops counting. */
export function saveFood(times: unknown, now = Date.now()) {
  if (!Array.isArray(times)) return undefined;
  logs = times.map(Number).filter((t) => Number.isFinite(t) && t > now - 48 * 3600_000).slice(-100);
  reportedAt = now;
  try { mkdirSync(process.env.DATA_DIR ?? ".", { recursive: true }); writeFileSync(FILE, JSON.stringify({ logs, reportedAt })); } catch {}
  return { owed: owed(now, logs), quiet: quiet(now) };
}

export function nagText(meals: string[], now: number, lastReport: number) {
  const blind = now - lastReport > 3600_000 ? " I haven't heard from your phone's food log in a while: open Tailscale and Nyx." : "";
  return `Boss, log your ${meals.join(" and ")} in SnapCalorie. Haven't eaten? Eat something, then log it.${blind}`;
}

export function startFoodNag(send: (text: string) => Promise<unknown>) {
  let last = 0;
  setInterval(() => {
    const now = Date.now(), meals = owed(now, logs);
    if (!meals.length) { last = 0; return; }
    if (quiet(now) || now - last < EVERY_MS) return;
    last = now;
    console.log(`[food] nagging for ${meals.join(", ")}`);
    void send(nagText(meals, now, reportedAt)).catch((e) => console.error("[food]", (e as Error).message));
  }, 60_000);
}
