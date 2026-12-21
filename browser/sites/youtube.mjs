import { getCached, mkResponse, safeClick, setCached, shot, stripQuery, withPage } from "../lib/core.mjs";
import { clipTranscript, dedupeLines, detectLogin, json3ToTranscript, parsePlayerResponse, pickCaptionTrack, ytId } from "../lib/pure.mjs";

const HOSTS = ["youtube.com", "youtu.be", "googlevideo.com", "ytimg.com", "google.com", "accounts.google.com"];
const META_TTL = 10 * 60_000;
const TR_TTL = 24 * 3_600_000;

export async function ytVideo({ id: rawId, frames = 0, tStart, tEnd }) {
  const start = Date.now();
  const id = ytId(rawId);
  if (!id) {
    return mkResponse({ ok: false, site: "youtube", kind: "video", status: "not_found", error: "invalid youtube id", ms: Date.now() - start });
  }

  const maxFrames = Math.min(Number(process.env.MEDIA_MAX_FRAMES ?? 4) || 4, 3, Math.max(0, Number(frames) || 0));
  const cachedMeta = getCached(`yt:meta:${id}`, META_TTL);
  const cachedTr = getCached(`yt:tr:${id}`, TR_TTL);
  if (cachedMeta && maxFrames === 0) {
    const trRaw = cachedTr?.transcript ?? "";
    const clipped = clipTranscript(trRaw, { tStart, tEnd, maxChars: 12000 });
    return mkResponse({
      ...cachedMeta,
      transcript: clipped.text,
      truncated: clipped.truncated,
      cached: true,
      ms: Date.now() - start,
    });
  }

  const pageUrl = `https://www.youtube.com/watch?v=${id}`;
  return withPage(HOSTS, async (page) => {
    let interceptedTranscript = "";
    page.on("response", async (res) => {
      try {
        if (interceptedTranscript) return;
        const u = res.url();
        if (u.includes("/api/timedtext") && res.status() === 200) {
          const body = await res.text();
          const tr = json3ToTranscript(body);
          if (tr) interceptedTranscript = tr;
        }
      } catch {}
    });

    await page.goto(pageUrl, { waitUntil: "domcontentloaded", timeout: 25_000 });
    await page.waitForTimeout(2500);

    const hasPw = (await page.locator('input[type="password"]:visible').count().catch(() => 0)) > 0;
    const loginSt = detectLogin(page.url(), hasPw);
    if (loginSt !== "ok") {
      return mkResponse({ ok: false, site: "youtube", kind: "video", status: loginSt, signedIn: false, url: stripQuery(page.url()), ms: Date.now() - start });
    }

    let rawPlayer = await page.evaluate(() => window.ytInitialPlayerResponse ?? null).catch(() => null);
    if (!rawPlayer) {
      rawPlayer = await page.content().catch(() => "");
    }
    const meta = parsePlayerResponse(rawPlayer);
    if (!meta) {
      return mkResponse({ ok: false, site: "youtube", kind: "video", status: "not_found", url: pageUrl, error: "could not parse video metadata", ms: Date.now() - start });
    }

    let transcript = cachedTr?.transcript ?? "";
    let transcriptSource = cachedTr?.source ?? "none";

    if (!transcript) {
      const track = pickCaptionTrack(meta.captionTracks);
      if (track?.baseUrl) {
        const jsonUrl = track.baseUrl.includes("fmt=") ? track.baseUrl : `${track.baseUrl}&fmt=json3`;
        const rawJson3 = await page.evaluate(async (u) => {
          try {
            const r = await fetch(u);
            return r.ok ? await r.text() : "";
          } catch {
            return "";
          }
        }, jsonUrl).catch(() => "");
        const parsed = json3ToTranscript(rawJson3);
        if (parsed) {
          transcript = parsed;
          transcriptSource = "caption_json3";
        }
      }
    }

    if (!transcript && interceptedTranscript) {
      transcript = interceptedTranscript;
      transcriptSource = "intercept";
    }

    if (!transcript) {
      const clicked = await safeClick(page, "Show transcript");
      if (clicked) {
        await page.waitForTimeout(1500);
        const panelLines = await page.evaluate(() => {
          const segs = [...document.querySelectorAll("ytd-transcript-segment-renderer")];
          return segs.map((el) => {
            const ts = el.querySelector(".segment-timestamp")?.textContent?.trim() ?? "";
            const txt = el.querySelector(".segment-text")?.textContent?.trim() ?? "";
            return txt ? (ts ? `[${ts}] ${txt}` : txt) : "";
          }).filter(Boolean).join("\n");
        }).catch(() => "");
        if (panelLines) {
          transcript = dedupeLines(panelLines, 40_000);
          transcriptSource = "panel";
        }
      }
    }

    if (transcript) {
      setCached(`yt:tr:${id}`, { ok: true, transcript, source: transcriptSource });
    }

    const shots = [];
    if (maxFrames > 0 && meta.lengthSeconds > 0) {
      const ratios = [0.1, 0.5, 0.85].slice(0, maxFrames);
      await page.setViewportSize({ width: 720, height: 540 }).catch(() => {});
      for (const r of ratios) {
        const targetSec = Math.max(1, Math.floor(meta.lengthSeconds * r));
        await page.evaluate((sec) => {
          const v = document.querySelector("video");
          if (v) {
            v.pause();
            v.currentTime = sec;
          }
        }, targetSec).catch(() => {});
        await page.waitForTimeout(700);
        const s = await shot(page, { maxBytes: 150_000, width: 720 }).catch(() => "");
        if (s) shots.push(s);
      }
    }

    const clipped = clipTranscript(transcript, { tStart, tEnd, maxChars: 12000 });
    const baseRes = mkResponse({
      ok: true,
      site: "youtube",
      kind: "video",
      status: "ok",
      signedIn: true,
      url: pageUrl,
      fields: {
        videoId: meta.videoId || id,
        title: meta.title,
        author: meta.author,
        views: meta.views,
        publishDate: meta.publishDate,
        lengthSeconds: meta.lengthSeconds,
        transcriptSource,
      },
      text: dedupeLines(meta.description, 2000),
      transcript: clipped.text,
      shots,
      truncated: clipped.truncated,
      cached: false,
      ms: Date.now() - start,
    });
    setCached(`yt:meta:${id}`, { ...baseRes, shots: [] });
    return baseRes;
  });
}
