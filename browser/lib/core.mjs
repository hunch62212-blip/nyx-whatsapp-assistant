import { chromium } from "playwright-core";
import { isAllowedNav, labelAllowed, stripControlChars } from "./pure.mjs";

let browser;
let downloadDenied = false;

export async function conn() {
  if (browser?.isConnected()) return browser;
  browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
  downloadDenied = false;
  browser.on("disconnected", () => {
    browser = undefined;
    downloadDenied = false;
  });
  if (!downloadDenied) {
    downloadDenied = true;
    try {
      const cdp = await browser.newBrowserCDPSession();
      await cdp.send("Browser.setDownloadBehavior", { behavior: "deny" }).catch(() => {});
      await cdp.detach().catch(() => {});
    } catch {}
  }
  return browser;
}

export function resetConn() {
  browser = undefined;
  downloadDenied = false;
}

// Strict 1-concurrency queue; depth > 6 or wait > 20s returns busy; priority jobs (/find) go to the head.
const pending = [];
let running = false;

function pump() {
  if (running || !pending.length) return;
  running = true;
  const item = pending.shift();
  const waited = Date.now() - item.enqueuedAt;
  if (waited > item.maxWaitMs) {
    running = false;
    item.resolve({ ok: false, status: "busy", error: "browser queue wait exceeded" });
    pump();
    return;
  }
  let done = false;
  const timer = setTimeout(() => {
    if (done) return;
    done = true;
    running = false;
    item.resolve({ ok: false, status: "timeout", error: `${item.name} timed out` });
    pump();
  }, item.timeoutMs);

  Promise.resolve()
    .then(() => item.fn())
    .then(
      (res) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        running = false;
        item.resolve(res);
        pump();
      },
      (err) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        running = false;
        item.reject(err);
        pump();
      },
    );
}

export const queue = {
  run(name, fn, { timeoutMs = 45_000, maxWaitMs = 20_000, priority = false } = {}) {
    if (pending.length > 6) {
      return Promise.resolve({ ok: false, status: "busy", error: "browser queue full" });
    }
    return new Promise((resolve, reject) => {
      const item = { name, fn, timeoutMs, maxWaitMs, enqueuedAt: Date.now(), resolve, reject };
      if (priority) pending.unshift(item);
      else pending.push(item);
      pump();
    });
  },
  depth() {
    return pending.length + (running ? 1 : 0);
  },
};

export async function withPage(allowedHosts, fn) {
  const b = await conn();
  const ctx = b.contexts()[0];
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  page.on("popup", (p) => { p.close().catch(() => {}); });
  await page.route("**/*", (route) => {
    const req = route.request();
    if (req.isNavigationRequest() && req.frame() === page.mainFrame()) {
      if (!isAllowedNav(req.url(), allowedHosts)) {
        return route.abort().catch(() => {});
      }
    }
    return route.continue().catch(() => {});
  });
  try {
    return await fn(page, ctx);
  } finally {
    await page.close().catch(() => {});
  }
}

const cacheMap = new Map();

export function getCached(key, ttlMs) {
  const hit = cacheMap.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > ttlMs) {
    cacheMap.delete(key);
    return undefined;
  }
  return { ...hit.val, cached: true };
}

export function setCached(key, val) {
  if (!val || val.ok !== true) return; // never cache non-ok results
  cacheMap.set(key, { at: Date.now(), val });
}

export async function shot(page, { maxBytes = 150_000, width } = {}) {
  if (width) {
    await page.setViewportSize({ width: Math.min(width, 720), height: 720 }).catch(() => {});
  }
  let buf = await page.screenshot({ type: "jpeg", quality: 55 });
  if (buf.length > maxBytes) {
    buf = await page.screenshot({ type: "jpeg", quality: 35 });
  }
  return buf.toString("base64");
}

export async function safeClick(page, label) {
  if (!labelAllowed(label)) return false;
  try {
    const btn = page.getByRole("button", { name: label, exact: true }).first();
    if (await btn.count()) {
      await btn.click({ timeout: 3000 });
      return true;
    }
    const txt = page.getByText(label, { exact: true }).first();
    if (await txt.count()) {
      await txt.click({ timeout: 3000 });
      return true;
    }
  } catch {}
  return false;
}

export function stripQuery(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return `${u.origin}${u.pathname}`;
  } catch {
    return String(rawUrl ?? "").split("?")[0];
  }
}

export function mkResponse({
  ok = true,
  site = "",
  kind = "",
  status = "ok",
  signedIn = true,
  url = "",
  fields = {},
  text = "",
  transcript,
  shots = [],
  audio,
  truncated = false,
  cached = false,
  fetchedAt = Date.now(),
  ms = 0,
  error,
}) {
  const out = {
    ok,
    site,
    kind,
    status,
    signedIn,
    url: stripQuery(url),
    fields,
    text: stripControlChars(text),
    ...(transcript !== undefined ? { transcript: stripControlChars(transcript) } : {}),
    shots,
    ...(audio !== undefined ? { audio } : {}),
    truncated,
    cached,
    fetchedAt,
    ms,
    ...(error ? { error: stripControlChars(error) } : {}),
  };
  return out;
}
