import { getCached, mkResponse, safeClick, setCached, shot, stripQuery, withPage } from "../lib/core.mjs";
import { dedupeLines, detectLogin, sySection } from "../lib/pure.mjs";

const HOSTS = ["sportsyou.com"];
const TTL = {
  home: 5 * 60_000,
  feed: 5 * 60_000,
  calendar: 15 * 60_000,
  teams: 60 * 60_000,
  team: 60 * 60_000,
};

const LOAD_LABELS = ["Load more", "Show more", "View more", "See more", "Older posts"];

function sectionUrl(sec, team) {
  if (sec === "team" && team) return `https://www.sportsyou.com/team/${team}`;
  return `https://www.sportsyou.com/${sec}`;
}

async function extractPageData(page) {
  return page.evaluate(() => {
    const main = document.querySelector("main") || document.querySelector('[role="main"]') || document.body;
    const text = (main?.innerText ?? "").trim();

    const blocks = [];
    const seen = new Set();
    const containers = (main || document.body).querySelectorAll("div, ul, section");
    for (const parent of containers) {
      const children = [...parent.children];
      if (children.length < 3) continue;
      const groups = new Map();
      for (const ch of children) {
        const key = `${ch.tagName}:${ch.className}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(ch);
      }
      for (const list of groups.values()) {
        if (list.length < 3) continue;
        for (const el of list) {
          const t = (el.innerText ?? "").replace(/\s+\n/g, "\n").trim();
          if (t.length >= 20 && !seen.has(t)) {
            seen.add(t);
            blocks.push(t.slice(0, 400));
            if (blocks.length >= 30) break;
          }
        }
        if (blocks.length >= 30) break;
      }
      if (blocks.length >= 30) break;
    }

    return { text, blocks };
  });
}

async function scrollDeepest(page) {
  return page.evaluate(() => {
    const all = [document.scrollingElement, ...document.querySelectorAll("*")].filter(Boolean);
    let best = document.scrollingElement || document.documentElement;
    let bestScore = 0;
    for (const el of all) {
      if (el.scrollHeight > el.clientHeight + 50 && el.scrollHeight > bestScore) {
        best = el;
        bestScore = el.scrollHeight;
      }
    }
    best.scrollTop += Math.max(400, best.clientHeight || 600);
  });
}

export async function syRead({ section = "home", team, more = 0 }) {
  const start = Date.now();
  const parsed = sySection(section, team);
  if (!parsed) {
    return mkResponse({ ok: false, site: "sportsyou", kind: "read", status: "not_found", error: "invalid section", ms: Date.now() - start });
  }
  const steps = Math.min(4, Math.max(0, Number(more) || 0));
  const key = `sy:${parsed.section}:${parsed.team ?? ""}:${steps}`;
  const hit = getCached(key, TTL[parsed.section]);
  if (hit) return { ...hit, ms: Date.now() - start };

  const targetUrl = sectionUrl(parsed.section, parsed.team);
  return withPage(HOSTS, async (page) => {
    await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 25_000 });
    await page.waitForTimeout(3000);

    const hasPw = (await page.locator('input[type="password"]:visible').count().catch(() => 0)) > 0;
    const loginSt = detectLogin(page.url(), hasPw);
    if (loginSt !== "ok") {
      return mkResponse({
        ok: false,
        site: "sportsyou",
        kind: parsed.section,
        status: loginSt,
        signedIn: false,
        url: stripQuery(page.url()),
        fields: { blocks: [] },
        shots: [],
        ms: Date.now() - start,
      });
    }

    let data = await extractPageData(page);
    let prevLen = data.text.length;
    for (let i = 0; i < steps; i++) {
      let clicked = false;
      for (const lbl of LOAD_LABELS) {
        if (await safeClick(page, lbl)) {
          clicked = true;
          break;
        }
      }
      if (!clicked) await scrollDeepest(page).catch(() => {});
      await page.waitForTimeout(1500);
      data = await extractPageData(page);
      if (data.text.length <= prevLen) break;
      prevLen = data.text.length;
    }

    const s1 = await shot(page, { maxBytes: 150_000 }).catch(() => "");
    const shots = s1 ? [s1] : [];
    const cleanText = dedupeLines(data.text, 12000);
    const res = {
      ...mkResponse({
        ok: true,
        site: "sportsyou",
        kind: parsed.section,
        status: "ok",
        signedIn: true,
        url: stripQuery(page.url()),
        fields: { section: parsed.section, team: parsed.team, blocks: data.blocks },
        text: cleanText,
        shots,
        truncated: data.text.length > 12000,
        cached: false,
        ms: Date.now() - start,
      }),
      blocks: data.blocks,
    };
    setCached(key, res);
    return res;
  });
}

export async function syDiscover() {
  const start = Date.now();
  return withPage(HOSTS, async (page) => {
    const endpoints = [];
    page.on("response", async (res) => {
      try {
        const u = new URL(res.url());
        if (!u.hostname.endsWith("sportsyou.com")) return;
        const ct = (res.headers()["content-type"] ?? "").toLowerCase();
        if (!ct.includes("json")) return;
        const txt = await res.text().catch(() => "");
        let keys = [];
        try {
          const parsed = JSON.parse(txt);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) keys = Object.keys(parsed).slice(0, 20);
        } catch {}
        endpoints.push({
          path: u.pathname,
          status: res.status(),
          keys,
          sample: txt.slice(0, 500),
        });
      } catch {}
    });

    for (const sec of ["home", "calendar", "teams"]) {
      await page.goto(sectionUrl(sec), { waitUntil: "domcontentloaded", timeout: 20_000 }).catch(() => {});
      await page.waitForTimeout(2000);
    }
    return { ok: true, site: "sportsyou", kind: "discover", endpoints: endpoints.slice(0, 50), ms: Date.now() - start };
  });
}
