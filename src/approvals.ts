import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

/** People the owner has approved to ask about his location, and requests waiting for his answer. */
const DATA_DIR = process.env.DATA_DIR ?? ".";
const FILE = `${DATA_DIR}/approved.json`;
let approved: string[] = [];
try { approved = JSON.parse(readFileSync(FILE, "utf8")); } catch {}
const save = () => { try { mkdirSync(DATA_DIR, { recursive: true }); writeFileSync(FILE, JSON.stringify(approved)); } catch {} };

const pending = new Map<string, { phone: string; chat: string; name: string; at: number }>(); // key: last 4 digits

export const isApproved = (phone?: string) => !!phone && approved.includes(phone);

/** Record a request; returns false if this person already has one waiting (so the owner is not pinged twice). */
export function addPending(phone: string, chat: string, name: string): boolean {
  const key = phone.slice(-4);
  const prev = pending.get(key);
  if (prev && Date.now() - prev.at < 3600_000) return false;
  pending.set(key, { phone, chat, name, at: Date.now() });
  return true;
}

/** Owner decision on a pending request: returns the requester's chat and name, or undefined if there is none. */
export function decide(last4: string, allow: boolean) {
  const p = pending.get(last4);
  if (!p) return undefined;
  pending.delete(last4);
  if (allow && !approved.includes(p.phone)) { approved.push(p.phone); save(); }
  return p;
}
