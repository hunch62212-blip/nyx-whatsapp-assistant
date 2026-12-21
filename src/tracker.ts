import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { saveLocation } from "./location.js";
import { saveActivity } from "./activity.js";
import { savePhone } from "./phone.js";
import { saveSleep } from "./sleep.js";

const safeEq = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Private HTTP endpoint for the owner's devices, protected by LOCATION_TOKEN:
 *  - POST /owntracks  OwnTracks location posts (token as Basic-auth password)
 *  - POST /activity   Mac frontmost-app reports (token as Bearer, or Basic password)
 * Bind to a private interface (LOCATION_BIND = Tailscale IP) so it isn't reachable from the internet.
 */
export function startTracker() {
  const token = process.env.LOCATION_TOKEN;
  if (!token) return console.log("[tracker] LOCATION_TOKEN not set, phone/Mac reporting disabled");
  const host = process.env.LOCATION_BIND ?? "127.0.0.1";
  const port = Number(process.env.LOCATION_PORT ?? 8787);

  const server = createServer((req, res) => {
    const reply = (code: number, body = "[]") => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(body); };
    const path = req.url?.split("?")[0];
    if (req.method !== "POST" || (path !== "/owntracks" && path !== "/activity" && path !== "/sleep")) return reply(404, "{}");

    const auth = req.headers.authorization ?? "";
    const pass = auth.startsWith("Bearer ")
      ? auth.slice(7)
      : auth.startsWith("Basic ") ? Buffer.from(auth.slice(6), "base64").toString().split(":").slice(1).join(":") : "";
    // /sleep accepts its own write-only token (SLEEP_TOKEN, baked into the phone app); everything else needs LOCATION_TOKEN.
    const want = path === "/sleep" && process.env.SLEEP_TOKEN ? process.env.SLEEP_TOKEN : token;
    if (!safeEq(pass, want)) return reply(401, "{}");

    let raw = "";
    req.on("data", (c) => { raw += c; if (raw.length > 200_000) req.destroy(); });
    req.on("end", async () => {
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
