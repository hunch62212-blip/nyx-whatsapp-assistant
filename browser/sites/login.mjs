import { conn, mkResponse, shot, stripQuery, withPage } from "../lib/core.mjs";
import { detectLogin } from "../lib/pure.mjs";

const SITES = {
  youtube: {
    loginUrl: "https://accounts.google.com/ServiceLogin?service=youtube",
    checkUrl: "https://www.youtube.com/",
    hosts: ["youtube.com", "accounts.google.com", "google.com"],
    cookies: ["SID", "HSID", "SSID", "SAPISID", "LOGIN_INFO"],
  },
  instagram: {
    loginUrl: "https://www.instagram.com/accounts/login/",
    checkUrl: "https://www.instagram.com/",
    hosts: ["instagram.com", "facebook.com"],
    cookies: ["sessionid", "ds_user_id"],
  },
  sportsyou: {
    loginUrl: "https://www.sportsyou.com/login",
    checkUrl: "https://www.sportsyou.com/home",
    hosts: ["sportsyou.com"],
    cookies: [],
  },
  grades: {
    loginUrl: (process.env.SELFSERVE_LOGIN_URL ?? ""),
    checkUrl: (process.env.SELFSERVE_GRADES_URL ?? ""),
    hosts: (process.env.SELFSERVE_HOSTS ?? "").split(",").filter(Boolean),
    cookies: [],
    // Self Serve bounces a dead session to EntryPointInvalidSessionAction.do, which has no password field,
    // so the generic detectLogin call would wrongly call it "ok". Require real gradebook content.
    detect: (url, body) =>
      /EntryPointInvalidSession|InvalidSession|HomeLoginAction|EntryPointHome|EntryPointLogin|\/login/i.test(url) ||
      !/\b(grade|grades|average|assignment|course|teacher|marking period|semester)\b/i.test(body)
        ? "signed_out"
        : "ok",
  },
};

const loginTabs = new Map();

export async function checkOneSite(site, deep = false) {
  const start = Date.now();
  const cfg = SITES[site];
  if (!cfg) {
    return mkResponse({ ok: false, site, kind: "login-check", status: "not_found", error: "unknown site", ms: Date.now() - start });
  }
  const b = await conn();
  const ctx = b.contexts()[0];

  if (!deep && cfg.cookies.length) {
    const cookies = await ctx.cookies(cfg.checkUrl).catch(() => []);
    const names = new Set(cookies.filter((c) => c.value).map((c) => c.name));
    const hasAuth = cfg.cookies.some((n) => names.has(n));
    if (!hasAuth) {
      return mkResponse({
        ok: true,
        site,
        kind: "login-check",
        status: "signed_out",
        signedIn: false,
        url: cfg.checkUrl,
        fields: { method: "cookies" },
        ms: Date.now() - start,
      });
    }
    if (site !== "sportsyou") {
      return mkResponse({
        ok: true,
        site,
        kind: "login-check",
        status: "ok",
        signedIn: true,
        url: cfg.checkUrl,
        fields: { method: "cookies" },
        ms: Date.now() - start,
      });
    }
  }

  return withPage(cfg.hosts, async (page) => {
    await page.goto(cfg.checkUrl, { waitUntil: "domcontentloaded", timeout: 25_000 });
    await page.waitForTimeout(2500);
    const hasPw = (await page.locator('input[type="password"]:visible').count().catch(() => 0)) > 0;
    const body = cfg.detect ? await page.evaluate(() => (document.body?.innerText || "").slice(0, 8000)).catch(() => "") : "";
    const status = cfg.detect ? cfg.detect(page.url(), body) : detectLogin(page.url(), hasPw);
    return mkResponse({
      ok: true,
      site,
      kind: "login-check",
      status,
      signedIn: status === "ok",
      url: stripQuery(page.url()),
      fields: { method: "deep", ...(cfg.detect ? { method2: "content" } : {}) },
      ms: Date.now() - start,
    });
  });
}

export async function loginCheck(site = "all", deep = false) {
  if (!site || site === "all") {
    const results = {};
    for (const key of Object.keys(SITES)) {
      results[key] = await checkOneSite(key, deep).catch((e) => ({ ok: false, site: key, status: "error", signedIn: false, error: String(e) }));
    }
    return { ok: true, kind: "login-check", sites: results, fetchedAt: Date.now() };
  }
  return checkOneSite(site.toLowerCase(), deep);
}

export async function loginOpen(site) {
  const start = Date.now();
  const key = String(site ?? "").toLowerCase();
  const cfg = SITES[key];
  if (!cfg) {
    return mkResponse({ ok: false, site: key, kind: "login-open", status: "not_found", error: "unknown site", ms: Date.now() - start });
  }
  const b = await conn();
  const ctx = b.contexts()[0];
  let page = loginTabs.get(key);
  if (!page || page.isClosed()) {
    page = await ctx.newPage();
    loginTabs.set(key, page);
  }
  await page.goto(cfg.loginUrl, { waitUntil: "domcontentloaded", timeout: 25_000 });
  await page.waitForTimeout(1500);
  await page.bringToFront().catch(() => {});
  const s = await shot(page).catch(() => "");
  return mkResponse({
    ok: true,
    site: key,
    kind: "login-open",
    status: "ok",
    signedIn: false,
    url: stripQuery(page.url()),
    shots: s ? [s] : [],
    text: `Opened ${key} login tab at ${stripQuery(page.url())}. Sign in via the viewer.`,
    ms: Date.now() - start,
  });
}
