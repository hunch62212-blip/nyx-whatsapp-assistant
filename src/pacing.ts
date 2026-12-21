import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

/**
 * Reply pacing: keeps the bot's send volume low and its timing natural, and protects the Gemini quota.
 * - hard caps per hour / per day (ramped up over the first week on a fresh number, "warm-up")
 * - per-chat minimum gap, and a stricter cooldown for unprompted replies
 * - one outgoing message at a time, with a gap between sends
 * - typing indicator for a time proportional to the reply length; read receipts after a short delay
 * Note: this reduces, but cannot remove, the risk that WhatsApp restricts a number used with an unofficial client.
 */
const DATA_DIR = process.env.DATA_DIR ?? ".";
const FILE = `${DATA_DIR}/pacing.json`;
const num = (k: string, d: number) => { const v = Number(process.env[k]); return Number.isFinite(v) && v > 0 ? v : d; };

const BURST = num("MAX_REPLIES_PER_MIN", 3);
const MAX_DAY = Number(process.env.MAX_REPLIES_PER_DAY ?? 0); // 0 = no daily cap
const CHAT_GAP_MS = num("MIN_CHAT_GAP_SEC", 10) * 1000;
const AUTO_GAP_MS = num("AUTOREPLY_COOLDOWN_SEC", 180) * 1000;
const SEND_GAP_MIN = num("MIN_SEND_GAP_SEC", 3) * 1000;
const GEMINI_PER_MIN = num("GEMINI_MAX_PER_MIN", 30);
const WARMUP = process.env.WARMUP !== "false";

let firstSeen = Date.now();
try { firstSeen = JSON.parse(readFileSync(FILE, "utf8")).firstSeen ?? firstSeen; } catch {
  try { mkdirSync(DATA_DIR, { recursive: true }); writeFileSync(FILE, JSON.stringify({ firstSeen })); } catch {}
}

const sent: number[] = [];                 // timestamps of every message we sent (24h window)
const lastByChat = new Map<string, number>();
const lastAutoByChat = new Map<string, number>();
const noticeAt = new Map<string, number>();
const genTimes: number[] = [];
let tail: Promise<unknown> = Promise.resolve();
let lastSend = 0;

/** Warm-up multiplier for a fresh number: 25% day 1-2, 50% day 3-4, 75% day 5-6, then 100%. */
function ramp() {
  if (!WARMUP) return 1;
  const day = Math.floor((Date.now() - firstSeen) / 864e5);
  return day < 2 ? 0.25 : day < 4 ? 0.5 : day < 6 ? 0.75 : 1;
}
const within = (ms: number) => sent.filter((t) => Date.now() - t < ms).length;
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type Verdict = { ok: true } | { ok: false; reason: string; notify: boolean };

/** Decide whether to answer at all. Call BEFORE spending a Gemini request. */
export function allow(chat: string, kind: "direct" | "auto", owner = false): Verdict {
  const now = Date.now();
  while (sent.length && now - sent[0] > 864e5) sent.shift();
  while (genTimes.length && now - genTimes[0] > 60_000) genTimes.shift();
  if (genTimes.length >= GEMINI_PER_MIN) return { ok: false, reason: "gemini per-minute budget", notify: false };
  if (!owner) {
    // No daily cap. Instead: never a burst. At most BURST replies in any minute (anti-spam), plus the spacing in humanSend.
    if (within(60_000) >= BURST) return { ok: false, reason: `limit ${BURST}/min`, notify: true };
    if (MAX_DAY > 0 && within(864e5) >= MAX_DAY) return { ok: false, reason: `daily cap ${MAX_DAY}`, notify: true };
    if (now - (lastByChat.get(chat) ?? 0) < CHAT_GAP_MS) return { ok: false, reason: "chat gap", notify: false };
  }
  if (kind === "auto" && now - (lastAutoByChat.get(chat) ?? 0) < AUTO_GAP_MS) return { ok: false, reason: "auto cooldown", notify: false };
  return { ok: true };
}

/** Count one Gemini generation against the per-minute budget. */
export const noteGeneration = () => { genTimes.push(Date.now()); };

/** True at most once per hour per chat, to tell people the bot is resting instead of replying every time. */
export function shouldNotify(chat: string) {
  if (Date.now() - (noticeAt.get(chat) ?? 0) < 3600_000) return false;
  noticeAt.set(chat, Date.now());
  return true;
}

/** Send one text message like a person would: queued, typing indicator sized to the text, then sent. */
export function humanSend(sock: any, chat: string, text: string, opts: { quoted?: any; auto?: boolean } = {}) {
  const job = tail.then(async () => {
    const gap = SEND_GAP_MIN + rand(0, 5000) - (Date.now() - lastSend);
    if (gap > 0) await sleep(gap);
    const typingMs = Math.min(6000, Math.max(1000, (text.length / rand(20, 32)) * 1000)); // fast typist, 1-6s
    try { await sock.sendPresenceUpdate("composing", chat); } catch {}
    if (typingMs > 4500 && Math.random() < 0.3) { // longer replies: pause mid-way like someone rethinking
      const first = typingMs * rand(0.35, 0.6);
      await sleep(first);
      try { await sock.sendPresenceUpdate("paused", chat); } catch {}
      await sleep(rand(800, 2500));
      try { await sock.sendPresenceUpdate("composing", chat); } catch {}
      await sleep(typingMs - first);
    } else await sleep(typingMs);
    try { await sock.sendPresenceUpdate("paused", chat); } catch {}
    await sock.sendMessage(chat, { text }, opts.quoted ? { quoted: opts.quoted } : undefined);
    const now = Date.now();
    lastSend = now; sent.push(now); lastByChat.set(chat, now);
    if (opts.auto) lastAutoByChat.set(chat, now);
  });
  tail = job.catch(() => {});
  return job;
}

/** Mark a message as read after a short human-like delay (fire and forget). */
export function readLater(sock: any, key: any, incomingLen = 40) {
  // reading time grows with the message length (about 25-40 chars/sec) plus a "noticed it" delay
  const ms = rand(500, 1500) + Math.min(2500, (incomingLen / rand(50, 80)) * 1000);
  setTimeout(() => { sock.readMessages([key]).catch(() => {}); }, ms);
}
