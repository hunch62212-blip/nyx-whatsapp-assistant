import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "nyx-sy-cli-"));
process.env.DATA_DIR = dir;

const { refreshSportsyou, sportsyouContext } = await import("./sportsyou.js");

try {
  const c = await refreshSportsyou(true);
  console.log("cache:", {
    ok: c.ok,
    signedIn: c.signedIn,
    error: c.error,
    events: c.events.length,
    scores: c.scores.length,
    posts: c.posts.length,
  });
  const staleMs = Math.max(15, Number(process.env.SPORTSYOU_STALE_MIN ?? 180) || 180) * 60_000;
  for (const role of ["owner", "family", "team", "other"] as const) {
    console.log(`\n=== viewer: ${role} ===`);
    console.log(sportsyouContext(c, Date.now(), role, staleMs));
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
