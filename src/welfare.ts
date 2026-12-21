import { humanSend } from "./pacing.js";
import { mqttConnected } from "./mqtt.js";
import { emailHealthy } from "./email.js";
import { sportsyouHealthy } from "./sportsyou.js";
import { viewerUrl } from "./browser.js";

/**
 * Every WELFARE_MINUTES (default 30): check what Nyx depends on and message the owner when something is wrong (once per
 * problem, plus a note when it recovers). It cannot report WhatsApp itself being down; the Mac-side watcher covers that.
 */
type Check = { key: string; ok: () => Promise<boolean>; bad: string; good: string };

const checks: Check[] = [
  {
    key: "google",
    ok: async () => {
      const url = process.env.BROWSER_URL;
      if (!url) return true;
      try { return ((await (await fetch(`${url}/status`, { signal: AbortSignal.timeout(40_000) })).json()) as any).google === true; } catch { return false; }
    },
    bad: "Google is signed out (or the server browser is down), so Find Hub location won't work. Sign in again at http://100.122.117.6:6080/vnc.html",
    good: "Google sign-in is back, Find Hub works again.",
  },
  {
    key: "mqtt",
    ok: async () => !process.env.MQTT_URL || mqttConnected(),
    bad: "my MQTT link is down, phone location by command won't work.",
    good: "MQTT link is back.",
  },
  {
    key: "gemini",
    ok: async () => {
      const key = process.env.GEMINI_API_KEY;
      if (!key) return false;
      try { return (await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(15_000) })).ok; } catch { return false; }
    },
    bad: "my Gemini key or connection is failing, so replies won't work.",
    good: "Gemini is working again.",
  },
  {
    key: "imap",
    ok: emailHealthy,
    bad: "Gmail IMAP failed (app password revoked or 2-Step Verification off), so email alerts are paused.",
    good: "Gmail IMAP is working again.",
  },
  {
    key: "sportsyou",
    ok: sportsyouHealthy,
    bad: `SportsYou is signed out, sign in again at ${viewerUrl()}`,
    good: "SportsYou is signed in again.",
  },
];

export function startWelfare(getSock: () => any, ownerJid: () => string) {
  if (process.env.WELFARE === "false") return;
  const every = Math.max(5, Number(process.env.WELFARE_MINUTES ?? 30)) * 60_000;
  const down = new Set<string>();
  const run = async () => {
    for (const c of checks) {
      let ok = false;
      try { ok = await c.ok(); } catch {}
      const was = down.has(c.key);
      if (!ok && !was) { down.add(c.key); await tell(`Boss, ${c.bad}`); }
      else if (ok && was) { down.delete(c.key); await tell(`Boss, ${c.good}`); }
      console.log(`[welfare] ${c.key}: ${ok ? "ok" : "PROBLEM"}`);
    }
  };
  const tell = async (text: string) => {
    const sock = getSock(), jid = ownerJid();
    if (!sock || jid.startsWith("@")) return;
    try { await humanSend(sock, jid, text); } catch (e) { console.error("[welfare] could not message owner", e); }
  };
  setTimeout(run, 2 * 60_000); // first check shortly after start, then on a timer
  setInterval(run, every);
}
