import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const DATA_DIR = process.env.DATA_DIR ?? ".";
const FILE = `${DATA_DIR}/phone.json`;

type Phone = { batt?: number; charging?: string; conn?: string; at: number };
let phone: Phone | undefined;
try { phone = JSON.parse(readFileSync(FILE, "utf8")); } catch {}

/** OwnTracks fields: batt 0-100, bs 0 unknown / 1 unplugged / 2 charging / 3 full, conn w=wifi m=mobile o=offline. */
export function savePhone(d: any) {
  if (!Number.isFinite(d?.batt) && !d?.conn) return;
  const charging = d.bs === 2 ? "charging" : d.bs === 3 ? "fully charged" : d.bs === 1 ? "not charging" : undefined;
  const conn = d.conn === "w" ? "Wi-Fi" : d.conn === "m" ? "mobile data" : d.conn === "o" ? "offline" : undefined;
  phone = { batt: Number.isFinite(d.batt) && d.batt >= 0 ? d.batt : phone?.batt, charging, conn, at: Date.now() };
  try { mkdirSync(DATA_DIR, { recursive: true }); writeFileSync(FILE, JSON.stringify(phone)); } catch {}
}

/** Prompt section. Only call for authorized senders. */
export function phoneContext(): string {
  if (!phone) return "PHONE STATUS (private): no data yet.";
  const mins = Math.round((Date.now() - phone.at) / 60000);
  const age = mins < 1 ? "just now" : mins < 60 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`;
  const parts = [phone.batt != null ? `battery ${phone.batt}%` : "", phone.charging ?? "", phone.conn ? `on ${phone.conn}` : ""].filter(Boolean);
  return `PHONE STATUS (the owner's phone, private; the person asking is authorized): ${parts.join(", ")}, updated ${age}.${mins > 30 ? " Data is old, the phone may be off, dead or out of signal." : ""}`;
}
