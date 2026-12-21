import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { syRead, viewerUrl } from "./browser.js";

export interface SyEvent {
  id: string;
  team?: string;
  title: string;
  start: string;
  end?: string;
  location?: string;
  kind: "game" | "practice" | "event";
}

export interface SyScore {
  id: string;
  team?: string;
  date: string;
  opponent: string;
  us?: number;
  them?: number;
  result?: "W" | "L" | "T";
}

export interface SyPost {
  id: string;
  team?: string;
  author: string;
  at: string;
  text: string;
}

export interface SyCache {
  fetchedAt: number;
  ok: boolean;
  signedIn: boolean;
  error?: string;
  events: SyEvent[];
  scores: SyScore[];
  posts: SyPost[];
  raw?: { section: string; text: string }[];
}

export const SPORTS_RE = /\b(sportsyou|practice|game|match|scrimmage|tournament|schedule|coach|score|roster|varsity|jv|away game|home game)\b/i;

const DATA_DIR = () => process.env.DATA_DIR ?? ".";
const FILE = () => `${DATA_DIR()}/sportsyou.json`;

function asKind(raw: unknown): SyEvent["kind"] {
  const s = String(raw ?? "").toLowerCase();
  if (/game|match|scrimmage|tournament|vs\b/.test(s)) return "game";
  if (/practice|training|lift|conditioning/.test(s)) return "practice";
  return "event";
}

function asResult(raw: unknown, us?: number, them?: number): "W" | "L" | "T" | undefined {
  const s = String(raw ?? "").trim().toUpperCase();
  if (s === "W" || s === "L" || s === "T") return s;
  if (typeof us === "number" && typeof them === "number") {
    return us > them ? "W" : us < them ? "L" : "T";
  }
  return undefined;
}

function parseBlocksHeuristically(
  section: string,
  text: string,
  blocks: string[],
  events: SyEvent[],
  scores: SyScore[],
  posts: SyPost[],
) {
  const items = blocks.length ? blocks : text.split(/\n{2,}/).map((x) => x.trim()).filter(Boolean);
  let idx = 0;
  for (const item of items) {
    idx++;
    const line = item.replace(/\s+/g, " ").trim();
    if (!line || line.length < 6) continue;

    // Score pattern like "vs Eagles W 4-2" or "12-8 vs ..."
    const scoreM = line.match(/\b(?:vs\.?|@)\s+([A-Za-z0-9 .'-]{2,40}).*?\b(\d{1,3})\s*[-:]\s*(\d{1,3})\b/i);
    if (scoreM && scores.length < 20) {
      const us = Number(scoreM[2]);
      const them = Number(scoreM[3]);
      const resM = line.match(/\b([WLT])\b/);
      scores.push({
        id: `sc_${section}_${idx}`,
        date: (line.match(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}|\b\d{1,2}\/\d{1,2}\b/i)?.[0]) ?? "",
        opponent: scoreM[1].trim(),
        us,
        them,
        result: asResult(resM?.[1], us, them),
      });
      continue;
    }

    if (section === "calendar" || /\b(practice|game|match|scrimmage|am|pm|\d{1,2}:\d{2})\b/i.test(line)) {
      if (section === "calendar" || /\b(practice|game|match|scrimmage)\b/i.test(line)) {
        if (events.length < 50) {
          events.push({
            id: `ev_${section}_${idx}`,
            title: line.slice(0, 140),
            start: (line.match(/\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun|[A-Z][a-z]{2}\s+\d{1,2}|\d{1,2}\/\d{1,2})[^,\n]{0,30}/)?.[0]) ?? "",
            kind: asKind(line),
          });
        }
        if (section === "calendar") continue;
      }
    }

    if ((section === "feed" || section === "home") && posts.length < 20) {
      const lines = item.split("\n").map((x) => x.trim()).filter(Boolean);
      const author = lines.length > 1 && lines[0].length < 40 ? lines[0] : "Team";
      const body = lines.length > 1 && lines[0].length < 40 ? lines.slice(1).join(" ") : line;
      posts.push({
        id: `po_${section}_${idx}`,
        author,
        at: "",
        text: body.slice(0, 500),
      });
    }
  }
}

export function parseSportsyou(raw: unknown): Omit<SyCache, "fetchedAt" | "ok" | "signedIn"> {
  const events: SyEvent[] = [];
  const scores: SyScore[] = [];
  const posts: SyPost[] = [];
  const rawList: { section: string; text: string }[] = [];

  if (!raw || typeof raw !== "object") {
    if (typeof raw === "string" && raw.trim()) {
      rawList.push({ section: "raw", text: raw.slice(0, 12_000) });
      parseBlocksHeuristically("home", raw, [], events, scores, posts);
    }
    return { events, scores, posts, raw: rawList };
  }

  const obj = raw as any;
  if (Array.isArray(obj.events)) {
    for (const e of obj.events.slice(0, 50)) {
      if (!e || typeof e !== "object") continue;
      events.push({
        id: String(e.id ?? `ev_${events.length + 1}`),
        team: e.team ? String(e.team) : undefined,
        title: String(e.title ?? e.name ?? "Event").slice(0, 160),
        start: String(e.start ?? e.date ?? ""),
        end: e.end ? String(e.end) : undefined,
        location: e.location ? String(e.location) : undefined,
        kind: asKind(e.kind ?? e.title),
      });
    }
  }
  if (Array.isArray(obj.scores)) {
    for (const s of obj.scores.slice(0, 20)) {
      if (!s || typeof s !== "object") continue;
      const us = typeof s.us === "number" ? s.us : undefined;
      const them = typeof s.them === "number" ? s.them : undefined;
      scores.push({
        id: String(s.id ?? `sc_${scores.length + 1}`),
        team: s.team ? String(s.team) : undefined,
        date: String(s.date ?? ""),
        opponent: String(s.opponent ?? "Opponent"),
        us,
        them,
        result: asResult(s.result, us, them),
      });
    }
  }
  if (Array.isArray(obj.posts)) {
    for (const p of obj.posts.slice(0, 20)) {
      if (!p || typeof p !== "object") continue;
      posts.push({
        id: String(p.id ?? `po_${posts.length + 1}`),
        team: p.team ? String(p.team) : undefined,
        author: String(p.author ?? "Unknown"),
        at: String(p.at ?? p.date ?? ""),
        text: String(p.text ?? "").slice(0, 500),
      });
    }
  }

  const sections = Array.isArray(obj) ? obj : Array.isArray(obj.sections) ? obj.sections : [obj];
  for (const s of sections) {
    if (!s || typeof s !== "object") continue;
    const secName = String(s.section ?? s.kind ?? "home");
    const text = typeof s.text === "string" ? s.text.slice(0, 12_000) : "";
    const blocks = Array.isArray(s.blocks) ? s.blocks.map(String) : Array.isArray(s.fields?.blocks) ? s.fields.blocks.map(String) : [];
    if (text) rawList.push({ section: secName, text });
    if (text || blocks.length) {
      parseBlocksHeuristically(secName, text, blocks, events, scores, posts);
    }
  }

  return {
    events: events.slice(0, 50),
    scores: scores.slice(0, 20),
    posts: posts.slice(0, 20),
    raw: rawList,
  };
}

export function sportsyouContext(
  c: SyCache | undefined,
  now: number,
  viewer: "owner" | "family" | "team" | "other",
  staleMs: number,
): string {
  if (!c || !c.signedIn) {
    return `SPORTSYOU: unavailable (signed out). Say you can't check SportsYou right now. Do NOT answer from memory, older info, or web search.`;
  }
  if (!c.ok || now - c.fetchedAt > staleMs) {
    const hours = Math.max(1, Math.round((now - c.fetchedAt) / 3_600_000));
    return `SPORTSYOU: unavailable (last good update ${hours}h ago). Say you can't check SportsYou right now. Do NOT answer from memory, older info, or web search.`;
  }

  const mins = Math.max(0, Math.round((now - c.fetchedAt) / 60_000));
  const out: string[] = [`SPORTSYOU (updated ${mins}m ago):`];

  if (c.events.length) {
    out.push("EVENTS:");
    for (const e of c.events.slice(0, 50)) {
      out.push(`- [${e.kind}] ${e.title}${e.start ? ` (${e.start}${e.end ? ` - ${e.end}` : ""})` : ""}${e.location ? ` @ ${e.location}` : ""}`);
    }
  } else {
    out.push("EVENTS: none listed.");
  }

  if (viewer !== "other" && c.scores.length) {
    out.push("SCORES:");
    for (const s of c.scores.slice(0, 20)) {
      const score = s.us !== undefined && s.them !== undefined ? ` ${s.us}-${s.them}` : "";
      out.push(`- ${s.date ? `${s.date}: ` : ""}vs ${s.opponent}${s.result ? ` (${s.result}${score})` : score}`);
    }
  }

  if (viewer === "owner" && c.posts.length) {
    out.push("POSTS:");
    for (const p of c.posts.slice(0, 20)) {
      out.push(`- ${p.author}${p.at ? ` (${p.at})` : ""}: ${p.text.slice(0, 500)}`);
    }
  }

  if (viewer === "owner" && c.raw?.length) {
    out.push("RAW PAGES (owner only):");
    for (const r of c.raw) {
      out.push(`--- ${r.section} ---\n${r.text.slice(0, 3500)}`);
    }
  }

  return out.join("\n");
}

let cache: SyCache | undefined;
let loadedDir = "";
let lastForcedAt = 0;
let lastSignedOutAlertAt = 0;
let ownerSender: ((t: string) => Promise<unknown>) | undefined;

function loadCache(): SyCache | undefined {
  const dir = DATA_DIR();
  if (cache && loadedDir === dir) return cache;
  loadedDir = dir;
  try {
    cache = JSON.parse(readFileSync(FILE(), "utf8")) as SyCache;
  } catch {
    cache = undefined;
  }
  return cache;
}

function saveCache(c: SyCache) {
  cache = c;
  try {
    mkdirSync(DATA_DIR(), { recursive: true });
    writeFileSync(FILE(), JSON.stringify(c));
  } catch (e) {
    console.error("[sportsyou] could not save cache", e);
  }
}

export function getSportsyouCache(): SyCache | undefined {
  return loadCache();
}

export function sportsyouEnabled(): boolean {
  return process.env.SPORTSYOU !== "false" && Boolean(process.env.BROWSER_URL?.trim());
}

export async function refreshSportsyou(force = false): Promise<SyCache> {
  const existing = loadCache();
  const now = Date.now();
  const refreshMs = Math.max(5, Number(process.env.SPORTSYOU_REFRESH_MIN ?? 30) || 30) * 60_000;
  if (!force && existing && existing.ok && now - existing.fetchedAt < refreshMs) {
    return existing;
  }
  if (force && now - lastForcedAt < 120_000 && existing) {
    return existing;
  }
  if (force) lastForcedAt = now;

  if (!process.env.BROWSER_URL?.trim()) {
    const fail: SyCache = {
      fetchedAt: existing?.fetchedAt ?? now,
      ok: false,
      signedIn: existing?.signedIn ?? false,
      error: "BROWSER_URL not set",
      events: existing?.events ?? [],
      scores: existing?.scores ?? [],
      posts: existing?.posts ?? [],
      raw: existing?.raw,
    };
    return fail;
  }

  const pages = (process.env.SPORTSYOU_PAGES ?? "calendar,feed")
    .split(",")
    .map((s) => s.trim())
    .filter((s): s is "home" | "calendar" | "feed" | "teams" => ["home", "calendar", "feed", "teams"].includes(s));

  const responses: { section: string; text: string; blocks?: string[] }[] = [];
  let signedIn = true;
  let anyOk = false;
  let err: string | undefined;

  for (const sec of pages.length ? pages : (["calendar", "feed"] as const)) {
    const r = await syRead(sec, { more: 2 });
    if (r.status === "signed_out" || r.signedIn === false) {
      signedIn = false;
      err = "signed out";
      break;
    }
    if (r.ok) {
      anyOk = true;
      responses.push({ section: sec, text: r.text ?? "", blocks: r.blocks ?? r.fields?.blocks });
    } else {
      err = r.error ?? r.status;
    }
  }

  if (!signedIn) {
    const out: SyCache = {
      fetchedAt: existing?.fetchedAt ?? now,
      ok: false,
      signedIn: false,
      error: "signed out",
      events: existing?.events ?? [],
      scores: existing?.scores ?? [],
      posts: existing?.posts ?? [],
      raw: existing?.raw,
    };
    saveCache(out);
    if (ownerSender && now - lastSignedOutAlertAt >= 6 * 3_600_000) {
      lastSignedOutAlertAt = now;
      await ownerSender(`SportsYou is signed out, sign in again at ${viewerUrl()}`).catch(() => {});
    }
    return out;
  }

  if (!anyOk) {
    const out: SyCache = {
      fetchedAt: existing?.fetchedAt ?? now,
      ok: false,
      signedIn: true,
      error: err ?? "unavailable",
      events: existing?.events ?? [],
      scores: existing?.scores ?? [],
      posts: existing?.posts ?? [],
      raw: existing?.raw,
    };
    saveCache(out);
    return out;
  }

  const parsed = parseSportsyou({ sections: responses });
  const out: SyCache = {
    fetchedAt: now,
    ok: true,
    signedIn: true,
    ...parsed,
  };
  saveCache(out);
  console.log(`[sportsyou] refreshed (${out.events.length} events, ${out.scores.length} scores, ${out.posts.length} posts)`);
  return out;
}

export async function sportsyouContextForQuery(
  viewer: "owner" | "family" | "team" | "other",
): Promise<string> {
  let c = loadCache();
  const now = Date.now();
  if (sportsyouEnabled() && (!c || !c.ok || now - c.fetchedAt > 10 * 60_000)) {
    c = await refreshSportsyou(true);
  }
  const staleMs = Math.max(15, Number(process.env.SPORTSYOU_STALE_MIN ?? 180) || 180) * 60_000;
  return sportsyouContext(c, Date.now(), viewer, staleMs);
}

let started = false;
export function startSportsyou(sendOwner: (t: string) => Promise<unknown>): void {
  ownerSender = sendOwner;
  if (started || !sportsyouEnabled()) return;
  started = true;
  loadCache();
  const everyMs = Math.max(5, Number(process.env.SPORTSYOU_REFRESH_MIN ?? 30) || 30) * 60_000;
  setTimeout(() => void refreshSportsyou(false), 30_000);
  setInterval(() => void refreshSportsyou(false), everyMs);
}

export const sportsyouHealthy = async (): Promise<boolean> => {
  if (!sportsyouEnabled()) return true;
  const c = loadCache();
  if (!c) return true;
  return c.signedIn;
};
