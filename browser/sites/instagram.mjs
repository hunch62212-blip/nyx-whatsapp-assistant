import { getCached, mkResponse, setCached, shot, stripQuery, withPage } from "../lib/core.mjs";
import { dedupeLines, detectLogin, igRef, parseIgOg } from "../lib/pure.mjs";

const HOSTS = ["instagram.com", "cdninstagram.com", "fbcdn.net", "facebook.com"];
const hitTimes = [];

function rateLimited() {
  const max = Math.max(1, Number(process.env.IG_MAX_PER_HOUR ?? 30) || 30);
  const now = Date.now();
  while (hitTimes.length && now - hitTimes[0] > 3_600_000) hitTimes.shift();
  if (hitTimes.length >= max) return true;
  hitTimes.push(now);
  return false;
}

// Public embed page: works signed out, gives the caption and author without an account.
async function igEmbed(page, ref) {
  const kind = ref.kind === "reel" ? "reel" : "p";
  await page.goto(`https://www.instagram.com/${kind}/${ref.code}/embed/captioned/`, {
    waitUntil: "domcontentloaded",
    timeout: 25_000,
  });
  await page.waitForTimeout(2500);
  const d = await page.evaluate(() => {
    const txt = (el) => (el?.innerText ?? "").replace(/\s+\n/g, "\n").trim();
    const user = txt(document.querySelector(".CaptionUsername, .UsernameText"));
    const caption = txt(document.querySelector(".Caption"));
    const body = txt(document.body);
    const img = document.querySelector('img[src*="cdninstagram"], img[src*="fbcdn"]');
    return { user, caption, body, img: img?.getAttribute("src") ?? "" };
  });
  const text = dedupeLines(d.caption || d.body, 8000);
  if (text.length < 15) return undefined;
  return { text, user: d.user, img: d.img };
}

export async function igPost({ code: rawCode, frames = 0, listen = 0 }) {  const start = Date.now();
  const ref = igRef(rawCode, "post");
  if (!ref) {
    return mkResponse({ ok: false, site: "instagram", kind: "post", status: "not_found", error: "invalid instagram post/reel code", ms: Date.now() - start });
  }
  if (rateLimited()) {
    return mkResponse({ ok: false, site: "instagram", kind: ref.kind, status: "busy", error: "instagram hourly limit reached", ms: Date.now() - start });
  }

  const maxFrames = Math.min(Number(process.env.MEDIA_MAX_FRAMES ?? 4) || 4, 4, Math.max(0, Number(frames) || 0));
  const url = `https://www.instagram.com/${ref.kind === "reel" ? "reel" : "p"}/${ref.code}/`;

  return withPage(HOSTS, async (page) => {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25_000 });
    await page.waitForTimeout(3000);

    const hasPw = (await page.locator('input[type="password"]:visible').count().catch(() => 0)) > 0;
    const loginSt = detectLogin(page.url(), hasPw);
    if (loginSt !== "ok") {
      const emb = await igEmbed(page, ref).catch(() => undefined);
      if (emb) {
        const s = await shot(page, { maxBytes: 150_000, width: 720 }).catch(() => "");
        return mkResponse({
          ok: true,
          site: "instagram",
          kind: ref.kind,
          status: "ok",
          signedIn: false,
          url: `https://www.instagram.com/${ref.kind === "reel" ? "reel" : "p"}/${ref.code}/`,
          fields: { source: "embed", user: emb.user, note: "read from the public embed page; no login needed" },
          text: emb.text,
          shots: s ? [s] : [],
          truncated: emb.text.length >= 8000,
          ms: Date.now() - start,
        });
      }
      const s = await shot(page, { maxBytes: 150_000, width: 720 }).catch(() => "");
      return mkResponse({
        ok: false,
        site: "instagram",
        kind: ref.kind,
        status: loginSt,
        signedIn: false,
        url: stripQuery(page.url()),
        shots: s ? [s] : [],
        ms: Date.now() - start,
      });
    }

    const extracted = await page.evaluate(() => {
      const meta = (prop) => document.querySelector(`meta[property="${prop}"]`)?.getAttribute("content") ?? "";
      const timeEl = document.querySelector("time");
      const timeText = timeEl?.getAttribute("datetime") || timeEl?.textContent || "";
      const main = document.querySelector("main") || document.querySelector("article") || document.body;
      const bodyText = (main?.innerText ?? "").trim();
      const video = document.querySelector("video");
      return {
        ogTitle: meta("og:title"),
        ogDesc: meta("og:description"),
        timeText,
        bodyText,
        hasVideo: Boolean(video),
        duration: video && Number.isFinite(video.duration) ? video.duration : 0,
        videoSrc: video?.currentSrc || video?.src || "",
      };
    });

    const og = parseIgOg({ title: extracted.ogTitle, description: extracted.ogDesc, timeText: extracted.timeText });
    const shots = [];

    if (maxFrames > 0 && extracted.hasVideo && extracted.duration > 0) {
      await page.setViewportSize({ width: 720, height: 720 }).catch(() => {});
      const ratios = [0.01, 0.4, 0.75, 0.95].slice(0, maxFrames);
      for (const r of ratios) {
        await page.evaluate((sec) => {
          const v = document.querySelector("video");
          if (v) {
            v.pause();
            v.currentTime = sec;
          }
        }, Math.max(0.1, extracted.duration * r)).catch(() => {});
        await page.waitForTimeout(650);
        const s = await shot(page, { maxBytes: 150_000, width: 720 }).catch(() => "");
        if (s) shots.push(s);
      }
    }

    // Always return at least one screenshot so the model can read the post even when the DOM is sparse.
    if (!shots.length) {
      const s = await shot(page, { maxBytes: 150_000, width: 720 }).catch(() => "");
      if (s) shots.push(s);
    }

    let audio;
    if (Number(listen) === 1 && extracted.videoSrc && /^https?:/i.test(extracted.videoSrc)) {
      audio = await page.evaluate(async (src) => {
        try {
          const r = await fetch(src);
          if (!r.ok) return undefined;
          const buf = await r.arrayBuffer();
          if (buf.byteLength > 2_500_000) return undefined;
          const bytes = new Uint8Array(buf);
          let bin = "";
          for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
          return { mime: (r.headers.get("content-type") || "video/mp4").split(";")[0], data: btoa(bin) };
        } catch {
          return undefined;
        }
      }, extracted.videoSrc).catch(() => undefined);
    }

    const text = dedupeLines(extracted.bodyText, 8000);
    return mkResponse({
      ok: true,
      site: "instagram",
      kind: ref.kind,
      status: "ok",
      signedIn: true,
      url,
      fields: og,
      text,
      shots,
      ...(audio ? { audio } : {}),
      truncated: extracted.bodyText.length > 8000,
      ms: Date.now() - start,
    });
  });
}

export async function igProfile({ user: rawUser }) {
  const start = Date.now();
  const user = igRef(rawUser, "profile");
  if (!user) {
    return mkResponse({ ok: false, site: "instagram", kind: "profile", status: "not_found", error: "invalid instagram username", ms: Date.now() - start });
  }
  if (rateLimited()) {
    return mkResponse({ ok: false, site: "instagram", kind: "profile", status: "busy", error: "instagram hourly limit reached", ms: Date.now() - start });
  }

  const cached = getCached(`ig:prof:${user}`, 5 * 60_000);
  if (cached) return { ...cached, ms: Date.now() - start };

  const url = `https://www.instagram.com/${user}/`;
  return withPage(HOSTS, async (page) => {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25_000 });
    await page.waitForTimeout(3000);

    const hasPw = (await page.locator('input[type="password"]:visible').count().catch(() => 0)) > 0;
    const loginSt = detectLogin(page.url(), hasPw);
    if (loginSt !== "ok") {
      const s = await shot(page, { maxBytes: 150_000, width: 720 }).catch(() => "");
      return mkResponse({
        ok: false,
        site: "instagram",
        kind: "profile",
        status: loginSt,
        signedIn: false,
        url: stripQuery(page.url()),
        shots: s ? [s] : [],
        ms: Date.now() - start,
      });
    }

    const extracted = await page.evaluate(() => {
      const meta = (prop) => document.querySelector(`meta[property="${prop}"]`)?.getAttribute("content") ?? "";
      const main = document.querySelector("main") || document.body;
      return {
        ogTitle: meta("og:title"),
        ogDesc: meta("og:description"),
        bodyText: (main?.innerText ?? "").trim(),
      };
    });
    const s = await shot(page, { maxBytes: 150_000, width: 720 }).catch(() => "");
    const res = mkResponse({
      ok: true,
      site: "instagram",
      kind: "profile",
      status: "ok",
      signedIn: true,
      url,
      fields: { user, ogTitle: extracted.ogTitle, ogDescription: extracted.ogDesc },
      text: dedupeLines(extracted.bodyText, 8000),
      shots: s ? [s] : [],
      truncated: extracted.bodyText.length > 8000,
      ms: Date.now() - start,
    });
    setCached(`ig:prof:${user}`, { ...res, shots: [] });
    return res;
  });
}
