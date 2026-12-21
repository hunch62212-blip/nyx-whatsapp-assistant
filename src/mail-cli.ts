import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "nyx-mail-cli-"));
process.env.DATA_DIR = dir;

const { pollOnce } = await import("./email.js");

const args = process.argv.slice(2);
const i = args.indexOf("--limit");
const limit = i >= 0 && Number(args[i + 1]) > 0 ? Number(args[i + 1]) : 30;

try {
  if (!process.env.GMAIL_USER || !process.env.GMAIL_APP_PASSWORD) {
    console.log("GMAIL_USER or GMAIL_APP_PASSWORD is not set; nothing to poll.");
    process.exit(0);
  }
  const rows = await pollOnce({ dryRun: true, limit });
  if (!rows.length) {
    console.log("No matching messages in range.");
  } else {
    for (const r of rows) {
      const preStr = r.pre.kind === "unsure" ? "unsure" : `${r.pre.kind}(${r.pre.why})`;
      const vStr = r.verdict ? `${r.verdict.action}/${r.verdict.category}: ${r.verdict.summary}` : "(no llm)";
      console.log(`${r.meta.from} | ${r.meta.subject} | ${preStr} | ${vStr} | ${r.action}`);
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
