import { getCached, mkResponse, setCached, shot, stripQuery, withPage } from "../lib/core.mjs";
import { dedupeLines, detectLogin } from "../lib/pure.mjs";

// School portal: Student Self Serve is the gradebook of record; Canvas is the backup.
const HOSTS = ["instructure.com", "sso.canvaslms.com"];

const SOURCES = {
  selfserve: (process.env.SELFSERVE_GRADES_URL ?? ""),
  canvas: (process.env.CANVAS_GRADES_URL ?? "https://canvas.instructure.com/grades"),
};
const ORDER = ["selfserve", "canvas"];
const TTL = 10 * 60_000;

async function extract(page) {
  return page.evaluate(() => {
    const main = document.querySelector("main") || document.body;
    const tables = [];
    for (const t of document.querySelectorAll("table")) {
      const rows = [];
      for (const tr of t.querySelectorAll("tr")) {
        const cells = [...tr.querySelectorAll("th,td")]
          .map((c) => (c.innerText || "").replace(/\s+/g, " ").trim())
          .filter(Boolean);
        if (cells.length) rows.push(cells.join(" | "));
        if (rows.length >= 80) break;
      }
      if (rows.length >= 2) tables.push(rows.join("\n").slice(0, 6000));
    }
    return { text: (main?.innerText ?? "").trim(), tables };
  });
}

async function readOne(src) {
  const start = Date.now();
  const url = SOURCES[src];
  return withPage(HOSTS, async (page) => {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForTimeout(3500);

    const hasPw = (await page.locator('input[type="password"]:visible').count().catch(() => 0)) > 0;
    const loginSt = detectLogin(page.url(), hasPw);
    const homeish = /HomeLoginAction|EntryPointHome|EntryPointInvalidSession|InvalidSession|login/i.test(page.url());
    if (loginSt !== "ok" || homeish) {
      return { ok: false, src, status: loginSt === "ok" ? "signed_out" : loginSt, url: stripQuery(page.url()), ms: Date.now() - start };
    }

    const data = await extract(page);
    const body = data.tables.length ? data.tables.join("\n\n") : data.text;
    const clean = dedupeLines(body, 14000);
    // A dead Self Serve session lands on a shell page (sometimes a scanner widget) with no grades in it.
    // Never report that as a real reading: require gradebook language before trusting the page.
    const looksLikeGrades = /\b(grade|grades|average|assignment|course|teacher|marking period|semester|class)\b/i.test(clean);
    if (!clean || !looksLikeGrades) {
      return mkResponse({
        ok: false,
        site: "grades",
        kind: src,
        status: "signed_out",
        signedIn: false,
        error: `not signed in to ${src === "canvas" ? "Canvas" : "Student Self Serve"} (page had no gradebook content)`,
        url: stripQuery(page.url()),
        ms: Date.now() - start,
      });
    }
    const s = await shot(page, { maxBytes: 150_000 }).catch(() => "");
    return mkResponse({
      ok: true,
      site: "grades",
      kind: src,
      status: "ok",
      signedIn: true,
      url: stripQuery(page.url()),
      fields: { source: src, tables: data.tables.length },
      text: clean,
      shots: s ? [s] : [],
      truncated: body.length > 14000,
      cached: false,
      ms: Date.now() - start,
    });
  });
}

/** Reads boss's grades from Student Self Serve (or Canvas). Read only. */
export async function gradesRead({ src = "auto" } = {}) {
  const start = Date.now();
  const pick = src === "auto" ? ORDER : [src];
  if (src !== "auto" && !SOURCES[src]) {
    return mkResponse({ ok: false, site: "grades", kind: "read", status: "not_found", error: "src must be auto, selfserve or canvas", ms: Date.now() - start });
  }

  let firstMiss;
  for (const one of pick) {
    const hit = getCached(`grades:${one}`, TTL);
    if (hit) return { ...hit, ms: Date.now() - start };
    const r = await readOne(one).catch((e) => ({ ok: false, src: one, status: "error", error: String(e).slice(0, 160) }));
    if (r.ok) {
      setCached(`grades:${one}`, { ...r, shots: [] });
      return { ...r, ms: Date.now() - start };
    }
    firstMiss = firstMiss ?? r;
  }
  return {
    ...mkResponse({ ok: false, site: "grades", kind: "read", status: firstMiss?.status ?? "error", ms: Date.now() - start }),
    error: firstMiss?.error && firstMiss.error !== "unavailable" ? firstMiss.error : "not signed in to Student Self Serve or Canvas",
    url: firstMiss?.url,
  };
}
