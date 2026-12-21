import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hardSignals, scanImportance, verdictToAction } from "./importance.js";
import { inQuiet, noteOwnerActivity, pagingConfig, requestPage, topicKeyFor } from "./paging.js";

export interface Waiting {
  key: string;
  chat: string;
  uid: string;
  name: string;
  role: "family" | "team" | "other";
  since: number;
  texts: string[];
  kind: "owner_addressed" | "nyx_silent";
  offeredAt?: number;
  expiresAt?: number;
}

export interface WaitingState {
  open: Record<string, Waiting>;
  perUser: Record<string, { offers: number[]; pings: number[]; pagePings?: number[] }>;
}

export interface WaitCfg {
  offerAfterMs: number;
  offerTtlMs: number;
  maxPingsPerDay: number;
  mutedChats?: string[];
}

const DATA_DIR = () => process.env.DATA_DIR ?? ".";
const FILE = () => `${DATA_DIR()}/waiting.json`;
const MUTED_FILE = () => `${DATA_DIR()}/muted.json`;

const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
};

export function waitConfig(env: NodeJS.ProcessEnv = process.env): WaitCfg {
  let mutedChats: string[] = [];
  try {
    const raw = JSON.parse(readFileSync(MUTED_FILE(), "utf8"));
    if (Array.isArray(raw)) mutedChats = raw.map(String);
  } catch {}
  return {
    offerAfterMs: num(env.WAIT_OFFER_MIN, 5) * 60_000,
    offerTtlMs: num(env.WAIT_OFFER_TTL_MIN, 30) * 60_000,
    maxPingsPerDay: num(env.WAIT_MAX_PINGS_PER_DAY, 2),
    mutedChats,
  };
}

let state: WaitingState | null = null;
let loadedDir = "";
const rejectNoticeAt = new Map<string, number>();

function loadState(): WaitingState {
  const dir = DATA_DIR();
  if (state && loadedDir === dir) return state;
  loadedDir = dir;
  try {
    const raw = JSON.parse(readFileSync(FILE(), "utf8"));
    state = {
      open: raw?.open && typeof raw.open === "object" ? raw.open : {},
      perUser: raw?.perUser && typeof raw.perUser === "object" ? raw.perUser : {},
    };
  } catch {
    state = { open: {}, perUser: {} };
  }
  return state;
}

function saveState(s: WaitingState) {
  try {
    mkdirSync(DATA_DIR(), { recursive: true });
    writeFileSync(FILE(), JSON.stringify(s));
  } catch (e) {
    console.error("[waiting] could not save", e);
  }
}

export function noteUnanswered(
  w: Omit<Waiting, "key" | "since" | "texts"> & { text: string },
): void {
  const s = loadState();
  const key = `${w.chat}|${w.uid}`;
  const now = Date.now();
  const prev = s.open[key];
  const snippet = w.text.trim().slice(0, 300);
  if (prev && (!prev.expiresAt || now <= prev.expiresAt)) {
    prev.name = w.name;
    prev.role = w.role;
    if (w.kind === "owner_addressed") prev.kind = "owner_addressed";
    if (snippet) prev.texts = [...prev.texts, snippet].slice(-5);
  } else {
    s.open[key] = {
      key,
      chat: w.chat,
      uid: w.uid,
      name: w.name,
      role: w.role,
      since: now,
      texts: snippet ? [snippet] : [],
      kind: w.kind,
    };
  }
  saveState(s);
}

export function noteAnswered(chat: string, uid?: string): void {
  const s = loadState();
  let changed = false;
  for (const [key, w] of Object.entries(s.open)) {
    if (w.chat === chat && w.kind === "nyx_silent" && (!uid || w.uid === uid)) {
      delete s.open[key];
      changed = true;
    }
  }
  if (changed) saveState(s);
}

export function noteOwnerSpoke(chat: string): void {
  noteOwnerActivity(chat);
  const s = loadState();
  let changed = false;
  for (const [key, w] of Object.entries(s.open)) {
    if (w.chat === chat) {
      delete s.open[key];
      changed = true;
    }
  }
  if (changed) saveState(s);
}

export function dueOffers(s: WaitingState, now: number, cfg: WaitCfg): Waiting[] {
  const muted = new Set(cfg.mutedChats ?? []);
  const seenUids = new Set<string>();
  const due: Waiting[] = [];
  for (const w of Object.values(s.open)) {
    if (w.offeredAt) continue;
    if (now - w.since < cfg.offerAfterMs) continue;
    if (muted.has(w.chat)) continue;
    if (seenUids.has(w.uid)) continue;
    const offers = s.perUser[w.uid]?.offers ?? [];
    const in2h = offers.filter((t) => now - t < 2 * 3_600_000).length;
    const in24h = offers.filter((t) => now - t < 86_400_000).length;
    if (in2h >= 1 || in24h >= 3) continue;
    seenUids.add(w.uid);
    due.push(w);
  }
  return due;
}

export function canPing(
  s: WaitingState,
  uid: string,
  chat: string,
  now: number,
  cfg: WaitCfg,
): { ok: true; w: Waiting } | { ok: false; why: "no_offer" | "expired" | "limit" } {
  const w = s.open[`${chat}|${uid}`];
  if (!w || !w.offeredAt) return { ok: false, why: "no_offer" };
  if (w.expiresAt && now > w.expiresAt) return { ok: false, why: "expired" };
  const pings = (s.perUser[uid]?.pings ?? []).filter((t) => now - t < 86_400_000);
  if (pings.length >= cfg.maxPingsPerDay) return { ok: false, why: "limit" };
  return { ok: true, w };
}

function offerText(w: Waiting): string {
  const base = `boss hasn't gotten back to you yet. if it's something he needs to know now, reply "!ping" and what it's about and i'll check if it's worth pinging him`;
  return w.chat.endsWith("@g.us") ? `${w.name}, ${base}` : base;
}

let started = false;
export function startWaiting(send: (chat: string, text: string) => Promise<unknown>): void {
  if (started) return;
  started = true;
  loadState();
  setInterval(async () => {
    try {
      const s = loadState();
      const cfg = waitConfig();
      const now = Date.now();
      let pruned = false;
      for (const [key, w] of Object.entries(s.open)) {
        if (w.expiresAt && now > w.expiresAt + 60 * 60_000) {
          delete s.open[key];
          pruned = true;
        }
      }
      const list = dueOffers(s, now, cfg);
      if (!list.length) {
        if (pruned) saveState(s);
        return;
      }
      for (const w of list) {
        w.offeredAt = now;
        w.expiresAt = now + cfg.offerTtlMs;
        const u = (s.perUser[w.uid] ??= { offers: [], pings: [] });
        u.offers = [...u.offers.filter((t) => now - t < 86_400_000), now];
        saveState(s);
        try {
          await send(w.chat, offerText(w));
          console.log(`[waiting] offered ping to ${w.name} in ${w.chat}`);
        } catch (e) {
          console.error("[waiting] offer send failed", e);
        }
      }
    } catch (e) {
      console.error("[waiting] tick error", e);
    }
  }, 30_000);
}

export async function handlePing(
  chat: string,
  uid: string,
  name: string,
  extra: string,
  chatTail: string,
): Promise<string> {
  const s = loadState();
  const cfg = waitConfig();
  const now = Date.now();
  const chk = canPing(s, uid, chat, now, cfg);
  if (!chk.ok) {
    if (chk.why === "expired") {
      delete s.open[`${chat}|${uid}`];
      saveState(s);
    }
    const lastNotice = rejectNoticeAt.get(chat) ?? 0;
    if (now - lastNotice < 3_600_000) return "";
    rejectNoticeAt.set(chat, now);
    if (chk.why === "expired") return "that ping offer expired — message again if it's still needed";
    if (chk.why === "limit") return "you've hit the daily limit for pinging him";
    return "there's no active ping offer right now";
  }

  const w = chk.w;
  const u = (s.perUser[uid] ??= { offers: [], pings: [], pagePings: [] });
  u.pings = [...u.pings.filter((t) => now - t < 86_400_000), now];
  saveState(s);

  const combined = [extra, ...w.texts].filter(Boolean).join("\n");
  const sig = hardSignals(combined);
  const pCfg = pagingConfig();
  const ownerState = inQuiet(now, pCfg.quiet, pCfg.tz) ? "in quiet hours / asleep" : "awake / away";
  const verdict = await scanImportance({
    name,
    role: w.role,
    texts: w.texts,
    ping: extra,
    chatTail,
    ownerState,
  });

  let action = verdictToAction(verdict, sig);
  const pagePings = (u.pagePings ?? []).filter((t) => now - t < 6 * 3_600_000);
  if (action === "page" && pagePings.length >= 1) {
    action = "message";
  }

  delete s.open[w.key];
  saveState(s);

  if (action === "decline") {
    return verdict?.nyx_can_answer
      ? "doesn't seem urgent enough to call him, i'll leave it for when he's back. want me to try answering it?"
      : "doesn't seem urgent enough to call him, i'll leave it for when he's back";
  }

  const urgency = action === "page"
    ? (sig.emergency || verdict?.urgency === "emergency" ? "emergency" : "high")
    : "normal";
  const summary = (verdict?.summary_for_owner || extra || w.texts[w.texts.length - 1] || "ping request").slice(0, 200);
  const res = await requestPage({
    topicKey: topicKeyFor("person", uid, summary),
    source: "person",
    requester: uid,
    requesterName: name,
    urgency,
    summary,
  });

  if (action === "page") {
    u.pagePings = [...pagePings, now];
    saveState(s);
    if (res.decision.kind === "merge") {
      return "he's already being pinged about something else, i added your note";
    }
    return "ok, pinging him now";
  }

  return "passed it on, he'll see it when he checks his phone";
}
