import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "…" : s);

const TVLY_PATHS = ["/opt/homebrew/bin/tvly", "/usr/local/bin/tvly", "/usr/bin/tvly"];
const tvlyBin = () => TVLY_PATHS.find((p) => existsSync(p));

/** True if web search is available: a Tavily API key, or the signed-in tvly CLI on this machine. */
export const searchAvailable = () => !!process.env.TAVILY_API_KEY || !!tvlyBin();

function format(d: any): string {
  const lines = (d.results ?? []).map((r: any) => `- ${r.title} (${r.url})\n  ${clip(String(r.content ?? ""), 500)}`);
  return clip(`${d.answer ? `Answer: ${d.answer}\n\n` : ""}Results:\n${lines.join("\n")}`, 6000);
}

export async function tavilySearch(query: string): Promise<string> {
  if (!query.trim()) throw new Error("empty query");
  const key = process.env.TAVILY_API_KEY;
  if (key) {
    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ query, max_results: 5, include_answer: true, search_depth: "basic" }),
    });
    if (!res.ok) throw new Error(`search ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return format(await res.json());
  }
  const bin = tvlyBin();
  if (!bin) throw new Error("web search is not configured");
  // The CLI keeps its own OAuth login fresh, so no key needs to be stored by the bot.
  return new Promise((resolve, reject) =>
    execFile(bin, ["search", query, "--json", "--max-results", "5"], { timeout: 30_000, maxBuffer: 2_000_000 }, (err, out) => {
      if (err) return reject(new Error("search failed"));
      try { resolve(format(JSON.parse(out))); } catch { reject(new Error("search returned unreadable output")); }
    }),
  );
}

function isPrivateIp(ip: string): boolean {
  if (ip.includes(":")) {
    const l = ip.toLowerCase();
    return l === "::1" || l === "::" || l.startsWith("fc") || l.startsWith("fd") || l.startsWith("fe80") || l.startsWith("::ffff:");
  }
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 10 || a === 127 || a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) // CGNAT / Tailscale
  );
}

/** Fetch a public web page as plain text. Refuses private/internal addresses. */
export async function readUrl(raw: string): Promise<string> {
  const url = new URL(raw);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("only http(s) links are allowed");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (/^(localhost)$|\.(local|internal|lan|ts\.net)$/i.test(host)) throw new Error("that address is private");
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (addrs.some((a) => isPrivateIp(a.address))) throw new Error("that address is private");

  const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { "User-Agent": "Mozilla/5.0 (compatible; TeamBot)" } });
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get("location");
    if (!loc) throw new Error("redirect without location");
    return readUrl(new URL(loc, url).toString()); // re-check each hop
  }
  if (!res.ok) throw new Error(`page returned ${res.status}`);
  const type = res.headers.get("content-type") ?? "";
  if (!/text|json|xml/i.test(type)) throw new Error(`unsupported content type ${type}`);
  const html = (await res.text()).slice(0, 400_000);
  const text = html
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/\s+/g, " ").trim();
  return clip(text, 8000);
}
