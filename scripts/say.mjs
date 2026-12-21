// Type messages here; they are posted to the chosen allowed chat from the bot's number.
import readline from "node:readline/promises";
const token = process.env.LOCATION_TOKEN;
const base = "http://127.0.0.1:8788";
const h = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
let chats;
try { chats = await (await fetch(`${base}/chats`, { headers: h })).json(); } catch { console.error("Can't reach the bot. Is `npm run dev` running?"); process.exit(1); }
if (!Array.isArray(chats) || !chats.length) { console.error("No allowed chats (or bad token)."); process.exit(1); }
chats.forEach((c, i) => console.log(`${i + 1}) ${c.name}`));
let cur = chats[Number((await rl.question("Pick a chat number: ")).trim()) - 1] ?? chats[0];
console.log(`\nSending to "${cur.name}". Type a message and press Enter. /switch to change chat, /quit to exit.\n`);
for (;;) {
  const t = (await rl.question("> ")).trim();
  if (!t) continue;
  if (t === "/quit") break;
  if (t === "/switch") { chats.forEach((c, i) => console.log(`${i + 1}) ${c.name}`)); cur = chats[Number((await rl.question("Chat number: ")).trim()) - 1] ?? cur; console.log(`Now sending to "${cur.name}"`); continue; }
  const r = await fetch(`${base}/say`, { method: "POST", headers: h, body: JSON.stringify({ chat: cur.id, text: t }) });
  console.log(r.ok ? "sent" : `failed (${r.status})`);
}
rl.close();
