import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { knownName } from "./users.js";

/**
 * Nyx starting a DM. Allowed recipients: the owner and the members of the HKHP Family group. Callers: the owner, or an HKHP member
 * asking Nyx to pass something on. Hard limits keep it from ever spamming (it is a new number).
 */
const DATA_DIR = process.env.DATA_DIR ?? ".";
const FILE = `${DATA_DIR}/family.json`;
type Member = { key: string; jid: string };           // key = phone (last 10) or WhatsApp id, same as users.ts ids
let members: Member[] = [];
let aliases: Record<string, string> = {};              // "mom" -> member key; only the owner can set these
try { const f = JSON.parse(readFileSync(FILE, "utf8")); members = f.members ?? []; aliases = f.aliases ?? {}; } catch {}
const save = () => { try { mkdirSync(DATA_DIR, { recursive: true }); writeFileSync(FILE, JSON.stringify({ members, aliases })); } catch {} };

let sender: ((jid: string, text: string) => Promise<unknown>) | undefined;
export const setDmSender = (fn: (jid: string, text: string) => Promise<unknown>) => { sender = fn; };

const bare = (j: string) => j.split(":")[0].split("@")[0];
/** Read the group's member list (the people Nyx may DM). */
export async function refreshFamily(sock: any, groupJid: string) {
  try {
    const meta = await sock.groupMetadata(groupJid);
    const me = new Set([bare(sock.user?.id ?? ""), bare(sock.user?.lid ?? "")]);
    members = (meta.participants ?? []).map((p: any) => {
      const jid: string = p.phoneNumber ?? p.jid ?? p.id;
      const key = jid.endsWith("@s.whatsapp.net") ? bare(jid).replace(/\D/g, "").slice(-10) : bare(jid);
      return { key, jid };
    }).filter((m: Member) => !me.has(bare(m.jid)));
    save();
    console.log(`[dm] family directory: ${members.length} members`);
  } catch (e) { console.warn("[dm] could not read the family group", (e as Error).message); }
}

/** Owner command: !alias mom 1839 */
export function setAlias(word: string, last4: string): string | undefined {
  const m = members.find((x) => x.key.endsWith(last4));
  if (!m) return undefined;
  aliases[word.toLowerCase().slice(0, 20)] = m.key; save();
  return m.key;
}

function resolve(to: string): Member | undefined {
  const t = to.trim().toLowerCase();
  const byAlias = aliases[t]; if (byAlias) return members.find((m) => m.key === byAlias);
  return members.find((m) => (knownName(m.key) ?? "").toLowerCase() === t) ?? members.find((m) => (knownName(m.key) ?? "").toLowerCase().includes(t) && t.length > 2) ?? (/^\d{4}$/.test(t) ? members.find((m) => m.key.endsWith(t)) : undefined);
}

const log: { at: number; key: string }[] = [];
/** Send a DM on someone's behalf. Returns a plain sentence for the model to relay. */
export async function sendDm(to: string, text: string, fromName: string, isOwner: boolean): Promise<string> {
  if (!sender) return "Messaging is not ready.";
  const ownerJid = `${(process.env.OWNER_PHONE ?? "").replace(/\D/g, "")}@s.whatsapp.net`;
  const toOwner = /^(boss|owner)$/i.test(to.trim());
  const m = toOwner ? { key: "owner", jid: ownerJid } : resolve(to);
  if (!m) return `I can't find "${to}" among the family. Ask boss to set a name with !alias, or give the last 4 digits.`;
  const now = Date.now();
  while (log.length && now - log[0].at > 3600_000) log.shift();
  if (log.length >= 6) return "I've sent enough DMs this hour, so I'll hold off.";
  if (m.key !== "owner" && log.some((l) => l.key === m.key && now - l.at < 600_000)) return "I already messaged them in the last 10 minutes, so I'll wait.";
  const body = text.replace(/\s+/g, " ").trim().slice(0, 350);
  if (!body) return "Nothing to send.";
  await sender(m.jid, isOwner || toOwner ? body : `${fromName} asked me to tell you: ${body}`);
  log.push({ at: now, key: m.key });
  console.log(`[dm] sent to …${m.key.slice(-4)} for ${fromName}`);
  return "Sent.";
}
