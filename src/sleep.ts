import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

/** Sleep sessions sent by the NyxSleep phone app (read from Health Connect). Private to the owner. */
const DATA_DIR = process.env.DATA_DIR ?? ".";
const FILE = `${DATA_DIR}/sleep.json`;
type Stage = { s: number; a: number; b: number };                 // type, start ms, end ms (Health Connect stage types)
type Session = { start: number; end: number; stages: Stage[] };
let sessions: Session[] = [];
try { sessions = JSON.parse(readFileSync(FILE, "utf8")); } catch {}
const TZ = () => process.env.TZ ?? "America/Chicago";

export function saveSleep(list: any[]) {
  for (const x of Array.isArray(list) ? list : []) {
    const start = Number(x?.start), end = Number(x?.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 20 * 3600_000) continue;
    const stages: Stage[] = (Array.isArray(x.stages) ? x.stages : []).slice(0, 200).map((g: any) => ({ s: Number(g.s), a: Number(g.a), b: Number(g.b) })).filter((g: Stage) => Number.isFinite(g.s) && g.b > g.a);
    sessions = sessions.filter((s) => s.start !== start);
    sessions.push({ start, end, stages });
  }
  sessions = sessions.filter((s) => Date.now() - s.end < 30 * 864e5).sort((a, b) => a.start - b.start);
  try { mkdirSync(DATA_DIR, { recursive: true }); writeFileSync(FILE, JSON.stringify(sessions)); } catch {}
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-US", { timeZone: TZ(), hour: "numeric", minute: "2-digit" });
const dayName = (ms: number) => new Date(ms).toLocaleDateString("en-US", { timeZone: TZ(), weekday: "long" });
const dur = (ms: number) => `${Math.floor(ms / 3600_000)}h ${Math.round((ms % 3600_000) / 60_000)}m`;

/** Totals per stage in ms. Types: 1 awake, 2 sleeping, 3 out of bed, 4 light, 5 deep, 6 REM, 7 awake in bed. */
function totals(s: Session) {
  const t = { awake: 0, light: 0, deep: 0, rem: 0, generic: 0 };
  for (const g of s.stages) {
    const d = g.b - g.a;
    if (g.s === 1 || g.s === 3 || g.s === 7) t.awake += d; else if (g.s === 4) t.light += d; else if (g.s === 5) t.deep += d; else if (g.s === 6) t.rem += d; else t.generic += d;
  }
  return t;
}

/** 0-100: duration (50), deep+REM share (30, only when stages exist), few wake-ups (20). */
function score(s: Session) {
  const t = totals(s), span = s.end - s.start, asleep = Math.max(1, span - t.awake);
  const hrs = asleep / 3600_000;
  const durPts = 50 * Math.min(1, hrs / 8) * (hrs > 10 ? 0.8 : 1);
  const staged = t.deep + t.rem > 0;
  const stagePts = staged ? 30 * Math.min(1, (t.deep + t.rem) / asleep / 0.35) : 20;      // no stage data: neutral-ish
  const wakePts = 20 * Math.max(0, 1 - t.awake / 3600_000);
  return { value: Math.round(durPts + stagePts + wakePts), staged };
}

function describe(s: Session) {
  const t = totals(s), sc = score(s), asleep = s.end - s.start - t.awake;
  const parts = [`${dayName(s.end)} night: in bed ${clock(s.start)}, up ${clock(s.end)}, asleep about ${dur(asleep)}`];
  if (sc.staged) parts.push(`deep ${dur(t.deep)}, REM ${dur(t.rem)}, light ${dur(t.light)}, awake ${dur(t.awake)}`);
  else parts.push("(the watch gave no stage breakdown, so judge by duration and timing only)");
  parts.push(`score ${sc.value}/100`);
  return parts.join("; ");
}

/** Prompt section for the owner only. */
export function sleepContext(): string {
  if (!sessions.length) return "SLEEP (boss only): no sleep data has arrived from his watch yet.";
  const main = sessions.filter((s) => s.end - s.start > 2 * 3600_000);          // ignore naps for the headline
  const last = main[main.length - 1] ?? sessions[sessions.length - 1];
  const week = main.slice(-7);
  const avg = week.length ? week.reduce((a, s) => a + (s.end - s.start - totals(s).awake), 0) / week.length : 0;
  const age = Math.round((Date.now() - last.end) / 3600_000);
  return `SLEEP (boss only, from his watch via Health Connect; last session ended ${age} h ago):
- ${describe(last)}
- last ${week.length} nights average ${dur(avg)} asleep
Rate it plainly (good / okay / poor) with the score, give one short reason, and say when he went to bed and woke. Don't diagnose or give medical advice. If the data is more than ~20 hours old, say it hasn't synced.`;
}
