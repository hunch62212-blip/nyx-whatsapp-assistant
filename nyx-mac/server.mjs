// nyx-mac: lets the Nyx bot (on your server) see and control this Mac.
// Listens on this Mac's Tailscale address (and 127.0.0.1), bearer token required.
// Contract with nyx/src/mac.ts: POST /action/<screenshot|click|type|key|open|shell|applescript>,
// GET/POST /context. shell and applescript are refused unless the bot sends confirmed:true,
// which it only does after boss replies !allow <code>.
// Kill switch: `touch ~/.nyx/mac-disabled` stops every action until the file is removed.
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { readFileSync, existsSync, appendFileSync, unlinkSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";

const HOME = os.homedir();
const NYX = path.join(HOME, ".nyx");
const BIN = path.join(NYX, "mac", "nyxctl");
const KILL = path.join(NYX, "mac-disabled");
const AUDIT = path.join(NYX, "mac-actions.log");
const PORT = Number(process.env.NYX_MAC_PORT ?? 8790);

const cfg = {};
try {
  for (const line of readFileSync(path.join(NYX, "mac.env"), "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) cfg[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch {}
const TOKEN = cfg.NYX_MAC_TOKEN ?? process.env.NYX_MAC_TOKEN ?? "";
if (TOKEN.length < 32) { console.error("NYX_MAC_TOKEN missing or too short in ~/.nyx/mac.env"); process.exit(1); }

const run = (file, args, opts = {}) => new Promise((resolve) => {
  const child = execFile(file, args, { timeout: 60_000, maxBuffer: 4_000_000, ...opts }, (err, stdout, stderr) =>
    resolve({ ok: !err, code: err?.code ?? 0, stdout: String(stdout), stderr: String(stderr) + (err && !stderr ? String(err.message) : "") }));
  if (opts.input !== undefined) { child.stdin.end(opts.input); }
});

// ---- shared context (what Nyx did / what boss said by voice) ----
const context = [];
function note(source, text, action) {
  context.push({ at: new Date().toISOString(), source, action, text: String(text).slice(0, 500) });
  if (context.length > 100) context.shift();
}
function audit(line) { try { appendFileSync(AUDIT, `${new Date().toISOString()} ${line}\n`); } catch {} }

// ---- actions ----
let lastScale = 1;
async function screenshot() {
  const file = path.join(os.tmpdir(), `nyx-shot-${process.pid}.jpg`);
  const cap = await run("/usr/sbin/screencapture", ["-x", "-m", "-t", "jpg", file]);
  if (!cap.ok) return { error: `screencapture failed: ${cap.stderr.trim() || cap.code}. Screen Recording permission may be missing.` };
  await run("/usr/bin/sips", ["-Z", "1400", file]);
  const dims = await run("/usr/bin/sips", ["-g", "pixelWidth", "-g", "pixelHeight", file]);
  const w = Number(dims.stdout.match(/pixelWidth:\s*(\d+)/)?.[1]);
  const h = Number(dims.stdout.match(/pixelHeight:\s*(\d+)/)?.[1]);
  const size = (await run(BIN, ["size"])).stdout.trim().split(" ").map(Number);
  if (!w || !h || size.length !== 2 || !size[0]) return { error: "could not read screen size" };
  lastScale = size[0] / w;
  const data = readFileSync(file);
  try { unlinkSync(file); } catch {}
  return { image: data, w, h };
}

const bad = (m) => ({ status: 400, json: { error: m } });
async function act(name, b) {
  switch (name) {
    case "screenshot": return await screenshot();
    case "click": {
      const x = Number(b.x), y = Number(b.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return bad("x and y must be numbers");
      const kind = ["left", "right", "double"].includes(b.button) ? b.button : "left";
      const r = await run(BIN, ["click", String(x * lastScale), String(y * lastScale), kind]);
      return r.ok ? {} : { status: 500, json: { error: r.stderr.trim() } };
    }
    case "type": {
      const text = String(b.text ?? "");
      if (!text || text.length > 2000) return bad("text must be 1-2000 characters");
      const r = await run(BIN, ["type"], { input: text });
      return r.ok ? {} : { status: 500, json: { error: r.stderr.trim() } };
    }
    case "key": {
      const key = String(b.key ?? "");
      if (!/^[a-z0-9+\-\[\]\\;',./=`]{1,40}$/i.test(key)) return bad("bad key");
      const r = await run(BIN, ["key", key]);
      return r.ok ? {} : { status: 500, json: { error: r.stderr.trim() } };
    }
    case "open": {
      const app = String(b.app ?? "");
      if (!/^[\w .+&'-]{1,60}$/.test(app)) return bad("bad app name");
      const r = await run("/usr/bin/open", ["-a", app]);
      return r.ok ? {} : { status: 500, json: { error: r.stderr.trim() || "could not open app" } };
    }
    case "move": {
      const x = Number(b.x), y = Number(b.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return bad("x and y must be numbers");
      const r = await run(BIN, ["move", String(x * lastScale), String(y * lastScale)]);
      return r.ok ? {} : { status: 500, json: { error: r.stderr.trim() } };
    }
    case "scroll": {
      const x = Number(b.x), y = Number(b.y), n = Math.max(1, Math.min(30, Math.round(Number(b.amount ?? 5))));
      if (!Number.isFinite(x) || !Number.isFinite(y)) return bad("x and y must be numbers");
      if (!["up", "down", "left", "right"].includes(b.direction)) return bad("direction must be up, down, left or right");
      const r = await run(BIN, ["scroll", String(x * lastScale), String(y * lastScale), b.direction, String(n)]);
      return r.ok ? {} : { status: 500, json: { error: r.stderr.trim() } };
    }
    case "drag": {
      const v = [b.x, b.y, b.x2, b.y2].map(Number);
      if (v.some((n) => !Number.isFinite(n))) return bad("x, y, x2, y2 must be numbers");
      const r = await run(BIN, ["drag", ...v.map((n) => String(n * lastScale))]);
      return r.ok ? {} : { status: 500, json: { error: r.stderr.trim() } };
    }
    case "wait": {
      const s = Math.max(0.2, Math.min(10, Number(b.seconds ?? 1)));
      await new Promise((r) => setTimeout(r, s * 1000));
      return { json: { ok: true } };
    }
    case "apps": {
      const r = await run("/usr/bin/osascript", ["-e",
        'tell application "System Events" to set front to name of first process whose frontmost is true\n' +
        'tell application "System Events" to set names to name of every process whose background only is false\n' +
        'set AppleScript\'s text item delimiters to ", "\nreturn "frontmost: " & front & "; running: " & (names as text)']);
      return r.ok ? { json: { text: r.stdout.trim() } } : { status: 500, json: { error: r.stderr.trim() } };
    }
    case "openurl": {
      const url = String(b.url ?? "");
      if (!/^https?:\/\/[^\s]{1,2000}$/i.test(url)) return bad("only http(s) URLs");
      const r = await run("/usr/bin/open", [url]);
      return r.ok ? {} : { status: 500, json: { error: r.stderr.trim() || "could not open url" } };
    }
    case "clipboard_get": {
      const r = await run("/usr/bin/pbpaste", []);
      return { json: { text: r.stdout.slice(0, 3000) || "(clipboard is empty or not text)" } };
    }
    case "clipboard_set": {
      const text = String(b.text ?? "");
      if (text.length > 5000) return bad("text too long");
      const r = await run("/usr/bin/pbcopy", [], { input: text });
      return r.ok ? {} : { status: 500, json: { error: r.stderr.trim() } };
    }
    case "shell": {
      if (b.confirmed !== true) return { status: 403, json: { error: "shell needs boss's approval" } };
      const r = await run("/bin/zsh", ["-c", String(b.cmd ?? "")], { cwd: HOME });
      return { json: { stdout: r.stdout.slice(0, 4000), stderr: r.stderr.slice(0, 2000), code: r.code } };
    }
    case "applescript": {
      if (b.confirmed !== true) return { status: 403, json: { error: "applescript needs boss's approval" } };
      const r = await run("/usr/bin/osascript", ["-e", String(b.script ?? "")]);
      return r.ok ? { json: { output: r.stdout.trim().slice(0, 4000) } } : { status: 500, json: { error: r.stderr.trim().slice(0, 1000) } };
    }
    default: return { status: 404, json: { error: "unknown action" } };
  }
}

// one action at a time, so clicks and keystrokes never interleave
let chain = Promise.resolve();
const serial = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };

// ---- http ----
const eq = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const handler = (req, res) => {
  const send = (status, obj) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
  if (!eq((req.headers.authorization ?? "").replace(/^Bearer /, ""), TOKEN)) return send(401, { error: "unauthorized" });
  const url = new URL(req.url ?? "/", "http://x");
  let raw = "";
  req.on("data", (c) => { raw += c; if (raw.length > 20_000) req.destroy(); });
  req.on("end", async () => {
    try {
      if (req.method === "GET" && url.pathname === "/context") {
        const n = Math.min(100, Number(url.searchParams.get("limit") ?? 20));
        return send(200, { entries: context.slice(-n) });
      }
      if (req.method === "POST" && url.pathname === "/context") {
        const { source, text } = JSON.parse(raw || "{}");
        note(String(source ?? "?").slice(0, 20), text ?? "");
        return send(200, { ok: true });
      }
      const m = url.pathname.match(/^\/action\/([a-z]+)$/);
      if (req.method === "POST" && m) {
        if (existsSync(KILL)) return send(503, { error: "Mac control is switched off (~/.nyx/mac-disabled exists)" });
        const body = JSON.parse(raw || "{}");
        const out = await serial(() => act(m[1], body));
        audit(`${m[1]} ${out.status ?? 200} ${JSON.stringify({ ...body, text: body.text ? `<${String(body.text).length} chars>` : undefined }).slice(0, 300)}`);
        if (out.image) {
          note("nyx", "took a screenshot", "screenshot");
          res.writeHead(200, { "Content-Type": "image/jpeg", "X-Shot-Width": out.w, "X-Shot-Height": out.h });
          return res.end(out.image);
        }
        if (out.error) return send(500, { error: out.error });
        if ((out.status ?? 200) < 400) note("nyx", m[1] === "shell" || m[1] === "applescript" ? `ran ${m[1]}` : JSON.stringify({ ...body, text: body.text ? "<typed>" : undefined }).slice(0, 200), m[1]);
        return send(out.status ?? 200, out.json ?? { ok: true });
      }
      send(404, { error: "not found" });
    } catch (e) { send(500, { error: String(e?.message ?? e) }); }
  });
};

// Bind to 127.0.0.1 and to the Tailscale address (retry: Tailscale may come up after login).
const bound = new Set();
function listen(host) {
  if (bound.has(host)) return;
  const srv = http.createServer(handler);
  srv.on("error", (e) => console.error(`[nyx-mac] ${host}:${PORT} ${e.code ?? e.message}`));
  srv.listen(PORT, host, () => { bound.add(host); console.log(`[nyx-mac] listening on ${host}:${PORT}`); });
}
function tailscaleAddr() {
  for (const list of Object.values(os.networkInterfaces()))
    for (const i of list ?? []) if (i.family === "IPv4" && /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(i.address)) return i.address;
}
listen("127.0.0.1");
setInterval(() => { const t = tailscaleAddr(); if (t) listen(t); }, 10_000).unref?.();
const t0 = tailscaleAddr(); if (t0) listen(t0);
setInterval(() => {}, 1 << 30); // keep alive
