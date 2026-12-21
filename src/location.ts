import { isApproved } from "./approvals.js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

// Only these phone numbers may share a location or ask about it (digits; matched on the last 10 digits).
const allowedDigits = () =>
  (process.env.LOCATION_ALLOWED ?? "").split(",").map((s) => s.replace(/\D/g, "").slice(-10)).filter((s) => s.length === 10);

const DATA_DIR = process.env.DATA_DIR ?? ".";
const FILE = `${DATA_DIR}/locations.json`;

type Loc = { lat: number; lng: number; at: number; live: boolean; address?: string };
let store: Record<string, Loc> = {};
try { store = JSON.parse(readFileSync(FILE, "utf8")); } catch {}

function persist() {
  try { mkdirSync(DATA_DIR, { recursive: true }); writeFileSync(FILE, JSON.stringify(store)); } catch (e) { console.error("[loc] could not save", e); }
}

/** Phone number (last 10 digits) of the sender (DM or group member) if it can be determined, else undefined. */
export function senderPhone(key: any): string | undefined {
  const candidates = [key?.participant, key?.participantAlt, key?.participantPn, key?.remoteJid, key?.remoteJidAlt, key?.senderPn];
  for (const j of candidates) {
    if (typeof j === "string" && j.endsWith("@s.whatsapp.net")) return j.split("@")[0].split(":")[0].replace(/\D/g, "").slice(-10);
  }
  return undefined;
}

export const isAuthorized = (phone?: string) => !!phone && (allowedDigits().includes(phone) || isApproved(phone));

async function geocode(lat: number, lng: number): Promise<string | undefined> {
  if (process.env.LOCATION_GEOCODE === "0") return undefined;
  try {
    const r = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&zoom=18&lat=${lat}&lon=${lng}`,
      {
        headers: { "User-Agent": "nyx-whatsapp-bot" },
        signal: AbortSignal.timeout(6000),
      },
    );
    return r.ok ? placeLabel(await r.json()) : undefined;
  } catch { return undefined; }
}

/** Turn a Nominatim reverse-geocode result into a short human place label, e.g. "Walmart, McArthur Dr, Carrollton". */
export function placeLabel(a: any): string | undefined {
  if (!a || typeof a !== "object") return undefined;
  const ad: Record<string, string> = a.address && typeof a.address === "object" ? a.address : {};
  const name = a.name || ad.amenity || ad.shop || ad.building || ad.leisure || ad.tourism || ad.office || "";
  const road = ad.road || ad.pedestrian || ad.footway || "";
  const street = road ? `${ad.house_number ? `${ad.house_number} ` : ""}${road}` : "";
  const city = ad.city || ad.town || ad.village || ad.suburb || ad.county || "";
  const parts = [name, street, city].filter((s) => typeof s === "string" && s.trim()).map((s) => s.trim());
  if (parts.length) return parts.join(", ");
  const fallback = typeof a.display_name === "string" ? a.display_name.split(",").slice(0, 3).join(",").trim() : "";
  return fallback || undefined;
}

/** Shareable maps link for a coordinate. */
export const mapsLink = (lat: number, lng: number) => `https://maps.google.com/?q=${lat},${lng}`;

export async function saveLocation(phone: string, lat: number, lng: number, live: boolean): Promise<boolean> {
  const prev = store[phone];
  const firstRecently = !prev || Date.now() - prev.at > 10 * 60 * 1000;
  const moved = !prev || Math.abs(prev.lat - lat) > 0.0005 || Math.abs(prev.lng - lng) > 0.0005;
  store[phone] = { lat, lng, at: Date.now(), live, address: moved ? await geocode(lat, lng) : prev?.address };
  persist();
  return firstRecently;
}

const ago = (ms: number) => {
  const m = Math.round(ms / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};

/** Prompt section with stored locations. Only call for authorized senders (DM or group). */
export function locationContext(): string {
  const entries = Object.entries(store);
  if (!entries.length) return "LIVE LOCATION (private): nobody has shared a location yet. Tell the user to send a WhatsApp live location to this chat.";
  const lines = entries.map(([p, l]) =>
    `- ${p === "owner" ? "the owner" : `number ending ${p.slice(-4)}`}: at ${l.address ? l.address : "an unnamed spot"} (${l.lat.toFixed(5)}, ${l.lng.toFixed(5)}), updated ${ago(Date.now() - l.at)}${l.live ? " via live sharing" : " (one-time share, may be stale)"}, map: ${mapsLink(l.lat, l.lng)}`);
  return `LIVE LOCATION (the person asking is authorized to see this; answer only what they ask):\n${lines.join("\n")}\nSay where he is in plain words ("at Walmart on McArthur") and always include the maps link. If the data is more than ~15 minutes old, say it may be out of date.`;
}
