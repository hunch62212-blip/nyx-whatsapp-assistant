// Pure helpers for browser extraction and security checks (no playwright import).

export const SAFE_CLICK_LABELS = new Set([
  "load more",
  "show more",
  "view more",
  "see more",
  "older posts",
  "show transcript",
]);

export const DENY_CLICK_RE = /\b(like|follow|subscribe|send|post|comments?|repl(y|ies)|share|save|delete|block|report|join|accept|rsvp|messages?|buy|pay)\b/i;

export function stripControlChars(s) {
  return String(s ?? "").replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");
}

export function dedupeLines(text, maxChars = 12000) {
  const clean = stripControlChars(text).replace(/\r\n?/g, "\n");
  const lines = clean.split("\n");
  const out = [];
  let prev = null;
  let blanks = 0;
  for (const raw of lines) {
    const line = raw.replace(/[ \t]+$/g, "");
    if (!line.trim()) {
      blanks++;
      if (blanks <= 1 && out.length) out.push("");
      continue;
    }
    blanks = 0;
    if (line === prev) continue;
    prev = line;
    out.push(line);
  }
  const joined = out.join("\n").trim();
  return joined.length > maxChars ? joined.slice(0, maxChars) : joined;
}

export function ytId(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s || /[\s"'<>\\]/.test(s)) return null;
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const host = u.hostname.toLowerCase();
    if (host === "youtu.be") {
      const id = u.pathname.split("/").filter(Boolean)[0] ?? "";
      return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host === "youtube.com" || host.endsWith(".youtube.com")) {
      const v = u.searchParams.get("v");
      if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
      const parts = u.pathname.split("/").filter(Boolean);
      if (["shorts", "live", "embed", "v"].includes(parts[0]) && /^[A-Za-z0-9_-]{11}$/.test(parts[1] ?? "")) {
        return parts[1];
      }
    }
  } catch {}
  return null;
}

const IG_RESERVED = new Set(["p", "reel", "reels", "tv", "stories", "explore", "accounts", "direct"]);

export function igRef(raw, kind = "post") {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s || /[\s"'<>\\]/.test(s)) return null;

  if (kind === "profile") {
    const bare = s.replace(/^@/, "");
    if (/^[A-Za-z0-9._]{1,30}$/.test(bare) && !bare.includes("..") && !IG_RESERVED.has(bare.toLowerCase())) {
      return bare;
    }
    try {
      const u = new URL(s);
      if (u.protocol !== "https:" && u.protocol !== "http:") return null;
      const host = u.hostname.toLowerCase();
      if (host !== "instagram.com" && !host.endsWith(".instagram.com")) return null;
      const parts = u.pathname.split("/").filter(Boolean);
      const user = parts[0] ?? "";
      if (parts.length === 1 && /^[A-Za-z0-9._]{1,30}$/.test(user) && !user.includes("..") && !IG_RESERVED.has(user.toLowerCase())) {
        return user;
      }
    } catch {}
    return null;
  }

  if (/^[A-Za-z0-9_-]{5,32}$/.test(s)) {
    return { kind: "post", code: s };
  }
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const host = u.hostname.toLowerCase();
    if (host !== "instagram.com" && !host.endsWith(".instagram.com")) return null;
    const parts = u.pathname.split("/").filter(Boolean);
    if (["p", "reel", "reels", "tv"].includes(parts[0]) && /^[A-Za-z0-9_-]{5,32}$/.test(parts[1] ?? "")) {
      return { kind: parts[0] === "p" ? "post" : "reel", code: parts[1] };
    }
  } catch {}
  return null;
}

const SY_SECTIONS = new Set(["home", "calendar", "feed", "teams", "team"]);

export function sySection(section, team) {
  if (typeof section !== "string") return null;
  const sec = section.trim().toLowerCase();
  if (!SY_SECTIONS.has(sec)) return null;
  if (sec === "team") {
    if (typeof team !== "string") return null;
    const t = team.trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(t)) return null;
    return { section: sec, team: t };
  }
  if (team !== undefined && team !== "") {
    if (typeof team !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(team.trim())) return null;
    return { section: sec, team: team.trim() };
  }
  return { section: sec };
}

function extractJsonObject(str, startIdx) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = startIdx; i < str.length; i++) {
    const ch = str[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === "\"") inStr = false;
      continue;
    }
    if (ch === "\"") inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(str.slice(startIdx, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function parsePlayerResponse(htmlOrObj) {
  let obj = null;
  if (htmlOrObj && typeof htmlOrObj === "object") {
    obj = htmlOrObj;
  } else if (typeof htmlOrObj === "string") {
    const m = htmlOrObj.match(/ytInitialPlayerResponse\s*=\s*\{/);
    if (m && m.index !== undefined) {
      const brace = htmlOrObj.indexOf("{", m.index);
      obj = extractJsonObject(htmlOrObj, brace);
    }
  }
  if (!obj || typeof obj !== "object") return null;
  const vd = obj.videoDetails;
  if (!vd || typeof vd !== "object") return null;
  const micro = obj.microformat?.playerMicroformatRenderer;
  const tracks = obj.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  return {
    videoId: String(vd.videoId ?? ""),
    title: stripControlChars(vd.title ?? "").slice(0, 300),
    author: stripControlChars(vd.author ?? "").slice(0, 120),
    views: vd.viewCount ? String(vd.viewCount) : "",
    publishDate: String(micro?.publishDate ?? micro?.uploadDate ?? ""),
    lengthSeconds: Number(vd.lengthSeconds) || 0,
    description: stripControlChars(vd.shortDescription ?? "").slice(0, 2000),
    captionTracks: Array.isArray(tracks) ? tracks : [],
  };
}

export function pickCaptionTrack(tracks, preferLang = "en") {
  if (!Array.isArray(tracks) || !tracks.length) return null;
  const lang = preferLang.toLowerCase();
  const isLang = (t) => String(t?.languageCode ?? "").toLowerCase().startsWith(lang);
  return (
    tracks.find((t) => isLang(t) && t.kind !== "asr") ||
    tracks.find((t) => isLang(t)) ||
    tracks.find((t) => t.kind !== "asr") ||
    tracks[0]
  );
}

function fmtTimestamp(ms) {
  const sec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function json3ToTranscript(jsonOrStr) {
  let obj = jsonOrStr;
  if (typeof jsonOrStr === "string") {
    try {
      obj = JSON.parse(jsonOrStr);
    } catch {
      return "";
    }
  }
  const events = obj?.events;
  if (!Array.isArray(events)) return "";
  const lines = [];
  for (const ev of events) {
    if (!Array.isArray(ev?.segs)) continue;
    const text = ev.segs.map((s) => String(s?.utf8 ?? "")).join("").replace(/\s+/g, " ").trim();
    if (!text) continue;
    lines.push(`[${fmtTimestamp(ev.tStartMs)}] ${stripControlChars(text)}`);
  }
  return lines.join("\n");
}

function parseTsSeconds(ts) {
  const parts = ts.split(":").map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

export function clipTranscript(text, opts = {}) {
  const { tStart, tEnd, maxChars = 12000 } = opts;
  const start = Number.isFinite(Number(tStart)) ? Number(tStart) : null;
  const end = Number.isFinite(Number(tEnd)) ? Number(tEnd) : null;
  let lines = String(text ?? "").split("\n");
  if (start !== null || end !== null) {
    lines = lines.filter((line) => {
      const m = line.match(/^\[(\d{1,2}:\d{2}(?::\d{2})?)\]/);
      if (!m) return true;
      const s = parseTsSeconds(m[1]);
      if (s === null) return true;
      if (start !== null && s < start) return false;
      if (end !== null && s > end) return false;
      return true;
    });
  }
  const joined = lines.join("\n").trim();
  const truncated = joined.length > maxChars;
  return {
    text: truncated ? joined.slice(0, maxChars) : joined,
    truncated,
  };
}

export function parseIgOg({ title = "", description = "", timeText = "" } = {}) {
  const cleanTitle = stripControlChars(title);
  const cleanDesc = stripControlChars(description);
  let likes = "";
  let comments = "";
  let author = "";
  let date = stripControlChars(timeText);
  let caption = "";

  const m = cleanDesc.match(/^([\d.,KkMm]+\s+likes?),\s*([\d.,KkMm]+\s+comments?)\s*-\s*([^\s:]+)(?:\s+on\s+([^:]+))?:\s*"?([\s\S]*?)"?$/i);
  if (m) {
    likes = m[1].trim();
    comments = m[2].trim();
    author = m[3].trim();
    if (!date && m[4]) date = m[4].trim();
    caption = m[5].trim();
  } else {
    const authM = cleanTitle.match(/^([^:(\n]+?)\s+(?:on Instagram|posted)/i);
    if (authM) author = authM[1].trim();
    caption = cleanDesc;
  }

  return {
    author: author.slice(0, 80),
    caption: caption.slice(0, 2000),
    likes,
    comments,
    date: date.slice(0, 80),
  };
}

export function detectLogin(url, hasPasswordField = false) {
  const u = String(url ?? "");
  if (/\/(checkpoint|challenge)\b/i.test(u)) return "checkpoint";
  if (hasPasswordField) return "signed_out";
  if (/accounts\.google\.com|\/(login|signin|sign-in|auth|accounts\/login)\b/i.test(u)) {
    return "signed_out";
  }
  return "ok";
}

export function isAllowedNav(url, allowedHosts) {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    return allowedHosts.some((allowed) => {
      const a = allowed.toLowerCase();
      return host === a || host.endsWith(`.${a}`);
    });
  } catch {
    return false;
  }
}

export function labelAllowed(label) {
  if (typeof label !== "string") return false;
  const norm = label.trim().toLowerCase().replace(/\s+/g, " ");
  if (!norm) return false;
  if (DENY_CLICK_RE.test(norm)) return false;
  return SAFE_CLICK_LABELS.has(norm);
}
