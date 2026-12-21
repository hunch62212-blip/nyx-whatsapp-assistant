// Send a WhatsApp DM to the owner through Nyx (bot on your server, /say console over Tailscale).
// Usage: node --env-file=.env scripts/send-owner.mjs "text"   or   echo "text" | node --env-file=.env scripts/send-owner.mjs
const token = process.env.LOCATION_TOKEN;
const base = process.env.NYX_CONSOLE ?? "http://100.122.117.6:8788";
let text = process.argv.slice(2).join(" ");
if (!text) { for await (const c of process.stdin) text += c; }
text = text.trim();
if (!token) { console.error("LOCATION_TOKEN missing (run with --env-file=.env)"); process.exit(1); }
if (!text) { console.error("nothing to send"); process.exit(1); }
const r = await fetch(`${base}/say`, {
  method: "POST",
  headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  body: JSON.stringify({ chat: "owner", text: text.slice(0, 3000) }),
}).catch((e) => ({ ok: false, status: String(e.cause?.code ?? e) }));
console.log(r.ok ? "sent" : `failed (${r.status})`);
process.exit(r.ok ? 0 : 1);
