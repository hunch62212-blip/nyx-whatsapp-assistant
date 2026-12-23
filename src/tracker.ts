import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { saveLocation } from "./location.js";
import { saveActivity } from "./activity.js";
import { savePhone } from "./phone.js";
import { WakeElection, parseClaim } from "./wake.js";
import { isStop, transcribe } from "./transcribe.js";
import { saveSleep } from "./sleep.js";

const safeEq = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Private HTTP endpoint for the owner's devices, protected by LOCATION_TOKEN:
 *  - POST /owntracks  OwnTracks location posts (token as Basic-auth password)
 *  - POST /activity   Mac frontmost-app reports (token as Bearer, or Basic password)
 *  - POST /sleep      Sleep session uploads (SLEEP_TOKEN if set, else LOCATION_TOKEN)
 *  - POST /voice      Voice assistant query from phone/Mac (VOICE_TOKEN if set, else LOCATION_TOKEN)
 *  - POST /wake       "I heard hey Nyx": answers whether this device won (see wake.ts); /wake/here = "I am listening"
 *  - GET  /health     Authenticated ping for the phone app (VOICE_TOKEN if set, else LOCATION_TOKEN)
 * Bind to a private interface (LOCATION_BIND = Tailscale IP) so it isn't reachable from the internet.
 */
const wakes = new WakeElection();
export function startTracker(onVoice?: (text: string) => Promise<string>) {
  const token = process.env.LOCATION_TOKEN;
  if (!token) return console.log("[tracker] LOCATION_TOKEN not set, phone/Mac reporting disabled");
  const host = process.env.LOCATION_BIND ?? "127.0.0.1";
  const port = Number(process.env.LOCATION_PORT ?? 8787);

  const server = createServer((req, res) => {
    const reply = (code: number, body = "[]") => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(body); };
    const path = req.url?.split("?")[0];
    const isHealth = req.method === "GET" && path === "/health";
    const isVoice = req.method === "POST" && path === "/voice" && !!onVoice;
    const isWake = req.method === "POST" && (path === "/wake" || path === "/wake/here");
    const isIngest = req.method === "POST" && (path === "/owntracks" || path === "/activity" || path === "/sleep");
    if (!isHealth && !isVoice && !isWake && !isIngest) return reply(404, "{}");

    const auth = req.headers.authorization ?? "";
    const pass = auth.startsWith("Bearer ")
      ? auth.slice(7)
      : auth.startsWith("Basic ") ? Buffer.from(auth.slice(6), "base64").toString().split(":").slice(1).join(":") : "";
    // /sleep accepts SLEEP_TOKEN; /voice and /health accept VOICE_TOKEN; everything else needs LOCATION_TOKEN.
    const want = path === "/sleep" && process.env.SLEEP_TOKEN
      ? process.env.SLEEP_TOKEN
      : (isVoice || isWake || isHealth) && process.env.VOICE_TOKEN ? process.env.VOICE_TOKEN : token;
    if (!safeEq(pass, want)) return reply(401, "{}");

    if (isHealth) return reply(200, JSON.stringify({ ok: true }));

    let raw = "";
    req.on("data", (c) => { raw += c; if (raw.length > (isVoice ? 3_000_000 : 200_000)) req.destroy(); });
    req.on("end", async () => {
      if (isWake) {
        try {
          const d = JSON.parse(raw), c = parseClaim(d);
          if (!c) return reply(400, "{}");
          if (path === "/wake/here") { wakes.here(c.device, d.listening !== false); return reply(200, "{}"); }
          return reply(200, JSON.stringify({ win: await wakes.claim(c) }));
        } catch { return reply(400, "{}"); }
      }
      if (isVoice && onVoice) {
        try {
          const { text, audio } = JSON.parse(raw || "{}");
          let said = typeof text === "string" ? text.trim() : "";
          if (!said && typeof audio === "string" && audio) said = await transcribe(Buffer.from(audio, "base64"));
          else if (!said) return reply(400, JSON.stringify({ error: "no text" }));
          said = said.slice(0, 1000);
          console.log("[tracker] voice query");
          return reply(200, JSON.stringify({ heard: said, reply: said && !isStop(said) ? await onVoice(said) : "" }));
        } catch (e) {
          return reply(500, JSON.stringify({ error: String((e as Error)?.message ?? e) }));
        }
      }
      try {
        const d = JSON.parse(raw);
        if (path === "/owntracks") {
          if (d?._type === "location") savePhone(d);
          if (d?._type === "location" && Number.isFinite(d.lat) && Number.isFinite(d.lon) && (d.acc ?? 0) < 2000) {
            await saveLocation("owner", d.lat, d.lon, true);
            console.log("[tracker] location update");
          }
        } else if (path === "/sleep") {
          saveSleep(d?.sessions);
          console.log(`[tracker] sleep update (${Array.isArray(d?.sessions) ? d.sessions.length : 0} sessions)`);
        } else {
          saveActivity(d?.app, d?.title, d?.idle);
          console.log("[tracker] activity update");
        }
      } catch {}
      reply(200);
    });
  });
  // A busy port must not take the WhatsApp bot down with it.
  server.on("error", (e) => console.error(`[tracker] disabled: ${(e as Error).message}`));
  server.listen(port, host, () => console.log(`[tracker] listening on ${host}:${port}`));
}
