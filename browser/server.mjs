import { createServer } from "node:http";
import { conn, getCached, queue, resetConn, setCached, withPage } from "./lib/core.mjs";
import { checkOneSite, loginCheck, loginOpen } from "./sites/login.mjs";
import { ytVideo } from "./sites/youtube.mjs";
import { syDiscover, syRead } from "./sites/sportsyou.mjs";
import { igPost, igProfile } from "./sites/instagram.mjs";
import { gradesRead } from "./sites/grades.mjs";

const ALLOW = (
  process.env.BROWSE_SITES ||
  "calendar.google.com,mail.google.com,studio.youtube.com,www.google.com,drive.google.com,app.metricool.com,github.com"
)
  .split(",")
  .map((x) => x.trim())
  .filter(Boolean);

async function find() {
  return queue.run(
    "find",
    () =>
      withPage(["www.google.com", "accounts.google.com", "google.com"], async (page) => {
        await page.goto("https://www.google.com/android/find", { waitUntil: "domcontentloaded", timeout: 20_000 });
        await page.waitForTimeout(6000);
        const dev = process.env.FIND_DEVICE;
        if (dev) {
          await page.getByText(dev, { exact: true }).first().click({ timeout: 5000 }).catch(() => {});
          await page.waitForTimeout(6000);
        }
        const url = page.url();
        const text = (await page.evaluate(() => document.body.innerText)).replace(/\n{3,}/g, "\n\n").slice(0, 3000);
        const shot = (await page.screenshot({ type: "jpeg", quality: 55 })).toString("base64");
        return { signedIn: !/accounts\.google\.com|\/android\/find\/about/.test(url), url, text, shot };
      }),
    { timeoutMs: 45_000, priority: true },
  );
}

async function status() {
  return queue.run("status", () =>
    withPage(["www.google.com", "accounts.google.com", "google.com"], async (page) => {
      await page.goto("https://www.google.com/android/find", { waitUntil: "domcontentloaded", timeout: 20_000 });
      await page.waitForTimeout(2500);
      return { google: !/accounts\.google\.com|\/android\/find\/about/.test(page.url()) };
    }),
  );
}

async function pageText(raw) {
  const hit = getCached(`page:${raw}`, 60_000);
  if (hit) return hit;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return { error: "bad url" };
  }
  if (u.protocol !== "https:" || !ALLOW.includes(u.hostname)) {
    return { error: `not an approved site (${u.hostname}). Approved: ${ALLOW.join(", ")}` };
  }
  const r = await queue.run("page", () =>
    withPage([...ALLOW, "accounts.google.com"], async (page) => {
      await page.goto(u.href, { waitUntil: "domcontentloaded", timeout: 25_000 });
      await page.waitForTimeout(3500);
      const now = new URL(page.url());
      if (!ALLOW.includes(now.hostname) && !/accounts\.google\.com/.test(now.hostname)) {
        return { error: `redirected to an unapproved site (${now.hostname})` };
      }
      const signedIn = !/accounts\.google\.com|\/login|\/signin/.test(page.url());
      const text = (await page.evaluate(() => document.body.innerText)).replace(/\n{3,}/g, "\n\n").slice(0, 6000);
      return { signedIn, url: page.url(), text };
    }),
  );
  if (r.text) setCached(`page:${raw}`, { ok: true, ...r });
  return r;
}

async function tabList() {
  const b = await conn();
  return {
    tabs: await Promise.all(
      b.contexts()[0].pages().map(async (p) => ({
        title: (await p.title().catch(() => "")).slice(0, 80),
        url: p.url().split("?")[0].slice(0, 120),
      })),
    ),
  };
}

let waPage;
async function wa() {
  const b = await conn();
  if (waPage && !waPage.isClosed()) return waPage;
  waPage =
    b.contexts()[0].pages().find((p) => p.url().startsWith("https://web.whatsapp.com")) ??
    (await b.contexts()[0].newPage());
  if (!waPage.url().startsWith("https://web.whatsapp.com")) {
    await waPage.goto("https://web.whatsapp.com", { waitUntil: "domcontentloaded", timeout: 30_000 });
  }
  return waPage;
}

async function waState(page) {
  return page.evaluate(() => (document.querySelector("#pane-side") ? "ready" : document.querySelector("canvas") ? "qr" : "loading"));
}

async function waOpen() {
  return queue.run("wa:open", async () => {
    const page = await wa();
    await page.waitForTimeout(4000);
    return { state: await waState(page), shot: (await page.screenshot({ type: "jpeg", quality: 55 })).toString("base64") };
  });
}

async function waChats() {
  return queue.run("wa:chats", async () => {
    const page = await wa();
    if ((await waState(page)) !== "ready") return { error: "WhatsApp Web is not signed in (scan the QR in the viewer)" };
    const text = (await page.evaluate(() => document.querySelector("#pane-side").innerText)).replace(/\n{2,}/g, "\n").slice(0, 6000);
    return { text };
  });
}

async function waChat(name) {
  return queue.run("wa:chat", async () => {
    const page = await wa();
    if ((await waState(page)) !== "ready") return { error: "WhatsApp Web is not signed in (scan the QR in the viewer)" };
    const box = page.locator('input[data-tab="3"], [contenteditable="true"][data-tab="3"]').first();
    await box.click({ timeout: 5000 });
    if (!(await page.evaluate(() => document.activeElement?.getAttribute("data-tab") === "3"))) {
      return { error: "search box not focused, aborted" };
    }
    await page.keyboard.press("Control+A").catch(() => {});
    await page.keyboard.type(String(name).slice(0, 40), { delay: 40 });
    await page.waitForTimeout(1500);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(2500);
    const text = await page.evaluate(() => (document.querySelector("#main") ? document.querySelector("#main").innerText : ""));
    await page.keyboard.press("Escape").catch(() => {});
    if (!text) return { error: `no chat found for "${name}"` };
    return { text: text.replace(/\n{2,}/g, "\n").slice(-7000) };
  });
}

createServer(async (req, res) => {
  const out = (c, b) => {
    res.writeHead(c, { "Content-Type": "application/json" });
    res.end(JSON.stringify(b));
  };
  if (req.method !== "GET" || !req.url) return out(404, {});

  const u = new URL(req.url, "http://x");
  const p = u.pathname;
  const q = u.searchParams;

  try {
    if (p === "/tabs") return out(200, await tabList());
    if (p === "/page") return out(200, await pageText(q.get("url") || ""));
    if (p === "/wa/open") return out(200, await waOpen());
    if (p === "/wa/chats") return out(200, await waChats());
    if (p === "/wa/chat") return out(200, await waChat(q.get("name") || ""));
    if (p === "/status") return out(200, await status());
    if (p === "/find") return out(200, await find());

    if (p === "/login-check") {
      const site = q.get("site") || "all";
      const deep = q.get("deep") === "1" || q.get("deep") === "true";
      const fn = () => (site === "all" ? loginCheck("all", deep) : checkOneSite(site, deep));
      return out(200, deep || site === "sportsyou" || site === "all" ? await queue.run("login-check", fn) : await fn());
    }
    if (p === "/login/open") {
      return out(200, await queue.run("login-open", () => loginOpen(q.get("site") || "")));
    }
    if (p === "/yt/video") {
      return out(
        200,
        await queue.run("yt:video", () =>
          ytVideo({
            id: q.get("id") || "",
            frames: q.get("frames") || 0,
            tStart: q.get("tStart") ?? undefined,
            tEnd: q.get("tEnd") ?? undefined,
          }),
        ),
      );
    }
    if (p === "/ig/post") {
      return out(
        200,
        await queue.run("ig:post", () =>
          igPost({
            code: q.get("code") || "",
            frames: q.get("frames") || 0,
            listen: q.get("listen") || 0,
          }),
        ),
      );
    }
    if (p === "/ig/profile") {
      return out(
        200,
        await queue.run("ig:profile", () => igProfile({ user: q.get("user") || "" })),
      );
    }
    if (p === "/sy/read") {
      return out(
        200,
        await queue.run("sy:read", () =>
          syRead({
            section: q.get("section") || "home",
            team: q.get("team") ?? undefined,
            more: q.get("more") || 0,
          }),
        ),
      );
    }
    if (p === "/sy/discover") {
      return out(200, await queue.run("sy:discover", () => syDiscover(), { timeoutMs: 60_000 }));
    }
    if (p === "/grades") {
      return out(
        200,
        await queue.run("grades", () => gradesRead({ src: q.get("src") || "auto" }), { timeoutMs: 90_000 }),
      );
    }

    return out(404, {});
  } catch (e) {
    resetConn();
    return out(500, { ok: false, status: "error", error: String(e).slice(0, 200) });
  }
}).listen(3100, "0.0.0.0", () => console.log("browser api on 3100"));
