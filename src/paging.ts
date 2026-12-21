import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { ntfyConfigured, pushUrgent } from "./notify.js";

export type Urgency = "emergency" | "high" | "normal" | "low";
export type PageSource = "person" | "email" | "note" | "owner-test";
export type PageState = "messaged" | "pushed" | "failed" | "suppressed";

export interface PageRecord {
  id: string;
  topicKey: string;
  source: PageSource;
  requester?: string;
  requesterName?: string;
  urgency: Urgency;
  summary: string;
  state: PageState;
  createdAt: number;
  pushedAt?: number;
  notes: string[];
}

export interface PagingState {
  pages: PageRecord[];
  lastPushAt: number;
  pushesToday: { day: string; n: number };
  ownerLastActiveAt: number;
  pausedUntil: number;
}

export interface PageRequest {
  topicKey: string;
  source: PageSource;
  requester?: string;
  requesterName?: string;
  urgency: Urgency;
  summary: string;
}

export type PageDecision =
  | { kind: "push"; reason: string }
  | { kind: "message"; reason: string }
  | { kind: "merge"; intoId: string; reason: string }
  | { kind: "drop"; reason: string };

export interface PagingConfig {
  cooldownMs: number;
  maxPerDay: number;
  topicTtlMs: number;
  ownerActiveMs: number;
  quiet: [string, string] | null;
  tz: string;
  enabled: boolean;
  dryRun: boolean;
}

const DATA_DIR = () => process.env.DATA_DIR ?? ".";
const FILE = () => `${DATA_DIR()}/paging.json`;
const KEEP_MS = 7 * 86_400_000;

const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : d;
};

function parseQuiet(raw: string | undefined): [string, string] | null {
  if (raw === undefined) return ["00:30", "13:00"];
  const trimmed = raw.trim();
  if (!trimmed || /^(off|none|false)$/i.test(trimmed)) return null;
  const m = trimmed.match(/^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/);
  return m ? [m[1], m[2]] : ["00:30", "13:00"];
}

export function pagingConfig(env: NodeJS.ProcessEnv = process.env): PagingConfig {
  return {
    cooldownMs: num(env.PAGE_COOLDOWN_MIN, 30) * 60_000,
    maxPerDay: num(env.PAGE_MAX_PER_DAY, 3),
    topicTtlMs: num(env.PAGE_TOPIC_TTL_H, 6) * 3_600_000,
    ownerActiveMs: num(env.PAGE_OWNER_ACTIVE_MIN, 10) * 60_000,
    quiet: parseQuiet(env.PAGE_QUIET),
    tz: env.TZ?.trim() || "America/Chicago",
    enabled: env.PAGING !== "false",
    dryRun: env.PAGE_DRY_RUN === "true",
  };
}

function toMinutes(hm: string): number {
  const [h, m] = hm.split(":").map(Number);
  return (h % 24) * 60 + (m || 0);
}

export function inQuiet(now: number, quiet: [string, string] | null, tz: string): boolean {
  if (!quiet) return false;
  const start = toMinutes(quiet[0]);
  const end = toMinutes(quiet[1]);
  if (start === end) return false;
  const hm = new Date(now).toLocaleTimeString("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const cur = toMinutes(hm);
  return start < end ? cur >= start && cur < end : cur >= start || cur < end;
}

function dayKey(now: number, tz: string): string {
  return new Date(now).toLocaleDateString("en-CA", { timeZone: tz });
}

export function topicKeyFor(source: PageSource, requester: string | undefined, text: string): string {
  const id = (requester ?? "").trim() || text.trim().slice(0, 40) || "unknown";
  if (source === "person") return `person:${id}`;
  if (source === "email") return `email:${id}`;
  if (source === "note") return `note:${id}`;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(text.trim())
    ? text.trim()
    : dayKey(Date.now(), process.env.TZ?.trim() || "America/Chicago");
  return `test:${day}`;
}

export function decidePage(s: PagingState, req: PageRequest, now: number, cfg: PagingConfig): PageDecision {
  if (!cfg.enabled) return { kind: "message", reason: "paging disabled" };
  if (now < s.pausedUntil) return { kind: "message", reason: "paging paused" };

  for (let i = s.pages.length - 1; i >= 0; i--) {
    const r = s.pages[i];
    if (r.topicKey === req.topicKey && now - r.createdAt < cfg.topicTtlMs) {
      if (r.notes.length >= 5) return { kind: "drop", reason: "topic note limit" };
      return { kind: "merge", intoId: r.id, reason: "same topic" };
    }
  }

  for (let i = s.pages.length - 1; i >= 0; i--) {
    const r = s.pages[i];
    if (r.state === "pushed" && now - (r.pushedAt ?? r.createdAt) < cfg.cooldownMs) {
      return { kind: "merge", intoId: r.id, reason: "global cooldown" };
    }
  }

  const today = dayKey(now, cfg.tz);
  const count = s.pushesToday.day === today ? s.pushesToday.n : 0;
  if (count >= cfg.maxPerDay) return { kind: "message", reason: "daily cap" };

  if (req.urgency === "normal" || req.urgency === "low") {
    return { kind: "message", reason: `urgency ${req.urgency}` };
  }

  if (req.urgency !== "emergency") {
    if (inQuiet(now, cfg.quiet, cfg.tz)) return { kind: "message", reason: "quiet hours" };
    if (s.ownerLastActiveAt > 0 && now - s.ownerLastActiveAt < cfg.ownerActiveMs) {
      return { kind: "message", reason: "owner recently active" };
    }
  }

  return { kind: "push", reason: req.urgency === "emergency" ? "emergency" : "high urgency" };
}

export function recoverBootState(s: PagingState, now = Date.now()): { state: PagingState; changed: boolean } {
  let changed = false;
  const pages = s.pages.filter((p) => {
    if (now - p.createdAt > KEEP_MS) {
      changed = true;
      return false;
    }
    return true;
  }).map((p) => {
    // A record left in "pushed" without a completion timestamp died mid-push; never re-push it.
    if (p.state === "pushed" && p.pushedAt === undefined) {
      changed = true;
      return { ...p, state: "failed" as const };
    }
    return p;
  });
  return { state: { ...s, pages }, changed };
}

function emptyState(): PagingState {
  return {
    pages: [],
    lastPushAt: 0,
    pushesToday: { day: "", n: 0 },
    ownerLastActiveAt: 0,
    pausedUntil: 0,
  };
}

let state: PagingState | null = null;
let loadedDir = "";
let ownerSender: ((text: string) => Promise<unknown>) | undefined;

function loadState(): PagingState {
  const dir = DATA_DIR();
  if (state && loadedDir === dir) return state;
  loadedDir = dir;
  try {
    const raw = JSON.parse(readFileSync(FILE(), "utf8")) as PagingState;
    const recovered = recoverBootState({
      pages: Array.isArray(raw.pages) ? raw.pages : [],
      lastPushAt: Number(raw.lastPushAt) || 0,
      pushesToday: raw.pushesToday ?? { day: "", n: 0 },
      ownerLastActiveAt: Number(raw.ownerLastActiveAt) || 0,
      pausedUntil: Number(raw.pausedUntil) || 0,
    });
    state = recovered.state;
    if (recovered.changed) saveState(state);
  } catch {
    state = emptyState();
  }
  return state;
}

function saveState(s: PagingState) {
  try {
    mkdirSync(DATA_DIR(), { recursive: true });
    s.pages = s.pages.filter((p) => Date.now() - p.createdAt <= KEEP_MS);
    writeFileSync(FILE(), JSON.stringify(s));
  } catch (e) {
    console.error("[paging] could not save", e);
  }
}

async function notifyOwner(text: string) {
  if (!ownerSender) return;
  try {
    await ownerSender(text);
  } catch (e) {
    console.error("[paging] whatsapp notify failed", e);
  }
}

export function startPaging(sendOwner: (text: string) => Promise<unknown>): void {
  ownerSender = sendOwner;
  loadState();
}

export function noteOwnerActivity(_chat: string): void {
  const s = loadState();
  s.ownerLastActiveAt = Date.now();
  saveState(s);
}

export async function requestPage(req: PageRequest): Promise<{ decision: PageDecision; record?: PageRecord }> {
  const cfg = pagingConfig();
  const s = loadState();
  const now = Date.now();
  const decision = decidePage(s, req, now, cfg);
  const who = req.requesterName || req.requester || req.source;

  if (decision.kind === "drop") {
    console.log(`[paging] drop (${decision.reason}) topic=${req.topicKey}`);
    return { decision };
  }

  if (decision.kind === "merge") {
    const target = s.pages.find((p) => p.id === decision.intoId);
    if (target) {
      const note = `${who}: ${req.summary}`.slice(0, 260);
      target.notes.push(note);
      saveState(s);
      console.log(`[paging] merged into ${target.id} (${decision.reason})`);
      await notifyOwner(`PAGE NOTE (${who}): ${req.summary}`);
      return { decision, record: target };
    }
  }

  if (decision.kind === "message") {
    const rec: PageRecord = {
      id: `pg_${now}_${Math.random().toString(36).slice(2, 7)}`,
      topicKey: req.topicKey,
      source: req.source,
      requester: req.requester,
      requesterName: req.requesterName,
      urgency: req.urgency,
      summary: req.summary,
      state: "messaged",
      createdAt: now,
      notes: [],
    };
    s.pages.push(rec);
    saveState(s);
    console.log(`[paging] message (${decision.reason}) from=${who}`);
    const prefix = req.urgency === "emergency" ? "URGENT " : "";
    await notifyOwner(`${prefix}PAGE (${decision.reason}) from ${who}: ${req.summary}`);
    return { decision, record: rec };
  }

  // Synchronous state mutation before await pushUrgent prevents concurrent requests from bypassing cooldown/cap.
  const today = dayKey(now, cfg.tz);
  if (s.pushesToday.day !== today) s.pushesToday = { day: today, n: 0 };
  s.pushesToday.n += 1;
  s.lastPushAt = now;
  const rec: PageRecord = {
    id: `pg_${now}_${Math.random().toString(36).slice(2, 7)}`,
    topicKey: req.topicKey,
    source: req.source,
    requester: req.requester,
    requesterName: req.requesterName,
    urgency: req.urgency,
    summary: req.summary,
    state: "pushed",
    createdAt: now,
    notes: [],
  };
  s.pages.push(rec);
  saveState(s);

  let pushOk = true;
  let pushErr = "";
  if (cfg.dryRun) {
    console.log(`[paging] dryRun push from=${who}: ${req.summary}`);
    rec.pushedAt = Date.now();
    saveState(s);
  } else {
    const res = await pushUrgent(`PAGE from ${who}`, req.summary);
    if (res.ok) {
      rec.pushedAt = Date.now();
      saveState(s);
    } else {
      pushOk = false;
      pushErr = res.error;
      rec.state = "failed";
      saveState(s);
    }
  }

  const notesLine = rec.notes.length ? `\nNotes:\n- ${rec.notes.join("\n- ")}` : "";
  const msg = pushOk
    ? `PAGE from ${who}: ${req.summary}${notesLine}\n(send !page off 2 to pause pages)`
    : `PUSH FAILED (${pushErr}): PAGE from ${who}: ${req.summary}${notesLine}`;
  await notifyOwner(msg);
  return { decision, record: rec };
}

export async function pageCommand(args: string): Promise<string> {
  const cfg = pagingConfig();
  const s = loadState();
  const now = Date.now();
  const parts = args.trim().split(/\s+/).filter(Boolean);
  const sub = (parts[0] ?? "status").toLowerCase();

  if (sub === "off") {
    const hrs = Math.min(24, Math.max(0.1, Number(parts[1]) || 2));
    s.pausedUntil = now + hrs * 3_600_000;
    saveState(s);
    return `paging paused for ${hrs}h (urgent WhatsApp messages still come through). send !page on to resume.`;
  }

  if (sub === "on") {
    s.pausedUntil = 0;
    saveState(s);
    return "paging resumed.";
  }

  if (sub === "test") {
    if (!cfg.enabled) return "paging is disabled (PAGE_ENABLED=false) — test not sent.";
    if (now < s.pausedUntil) return `paging is paused until ${new Date(s.pausedUntil).toLocaleTimeString("en-US", { timeZone: cfg.tz, hour: "numeric", minute: "2-digit" })} — test not sent. send !page on first.`;
    if (now - (s.lastPushAt || 0) < 60_000) return "already pushed within the last minute, not sending another test.";
    if (!ntfyConfigured()) return "ntfy is not configured (set NTFY_TOPIC).";
    s.lastPushAt = now;
    saveState(s);
    const res = await pushUrgent("Nyx test page", "Test urgent notification from Nyx");
    return res.ok ? `test push sent${res.id ? ` (${res.id})` : ""}.` : `test push failed: ${res.error}`;
  }

  const today = dayKey(now, cfg.tz);
  const used = s.pushesToday.day === today ? s.pushesToday.n : 0;
  const paused = now < s.pausedUntil ? `paused until ${new Date(s.pausedUntil).toLocaleTimeString("en-US", { timeZone: cfg.tz, hour: "numeric", minute: "2-digit" })}` : "active";
  const quiet = cfg.quiet ? `${cfg.quiet[0]}-${cfg.quiet[1]} (${inQuiet(now, cfg.quiet, cfg.tz) ? "in quiet" : "awake"})` : "off";
  return [
    `paging: ${cfg.enabled ? paused : "disabled"}`,
    `ntfy: ${ntfyConfigured() ? "configured" : "NTFY_TOPIC missing"}`,
    `pushes today: ${used}/${cfg.maxPerDay}`,
    `quiet: ${quiet}`,
    `recent records: ${s.pages.length}`,
  ].join("\n");
}
