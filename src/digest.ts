import { readdir, readFile } from "node:fs/promises";
import * as gh from "./github.js";

const MAX_CONTEXT_CHARS = 400_000;
const CONTEXT_DIR = process.env.CONTEXT_DIR ?? "context";

async function localContext(): Promise<string> {
  try {
    const files = (await readdir(CONTEXT_DIR)).filter((f) => /\.(md|txt)$/i.test(f) && !["README.md", "claude-history.md", "web-brief.md"].includes(f)).sort();
    let out = "";
    for (const f of files) {
      const text = (await readFile(`${CONTEXT_DIR}/${f}`, "utf8")).trim();
      if (text) out += `\n## ${f}\n${text}\n`;
    }
    return out.slice(0, MAX_CONTEXT_CHARS) || "(context folder is empty)";
  } catch {
    return "(no context folder)";
  }
}

let cached = "";
let builtAt = 0;
const TTL_MS = 10 * 60 * 1000;

/** One text snapshot of the repo, rebuilt at most every 10 minutes. Fed to the model as context. */
async function readExtra(file: string, max = 12_000): Promise<string> {
  try { return (await readFile(`${CONTEXT_DIR}/${file}`, "utf8")).trim().slice(0, max); } catch { return ""; }
}

export async function getDigest(): Promise<string> {
  if (cached && Date.now() - builtAt < TTL_MS) return cached;
  const user = process.env.GITHUB_USER;
  const safe = async (p: Promise<string>) => p.catch((e) => `(unavailable: ${e.message})`);

  const repos = await gh.listMyRepos();
  const team = await localContext();
  const [history, webBrief] = await Promise.all([readExtra("claude-history.md"), readExtra("web-brief.md", 6000)]);

  const sections = await Promise.all(
    repos.map(async (r, i) => {
      const main = i === 0; // primary repo gets more detail
      const [overview, commits, mine, prs, issues, tree] = await Promise.all([
        safe(gh.repoOverview(r)),
        safe(gh.listCommits({ limit: main ? 40 : 15 }, r)),
        user && main ? safe(gh.listCommits({ author: user, limit: 30 }, r)) : Promise.resolve(""),
        safe(gh.listPulls("all", main ? 20 : 8, r)),
        safe(gh.listIssues("all", main ? 20 : 8, r)),
        safe(gh.readFile("", r)),
      ]);
      return [
        `## REPO ${r}${main ? " (primary)" : ""}`,
        `### Overview\n${overview}`,
        `### Top-level files\n${tree}`,
        `### Recent commits\n${commits}`,
        mine ? `### Recent commits by ${user}\n${mine}` : "",
        `### Pull requests\n${prs}`,
        `### Issues\n${issues}`,
      ].filter(Boolean).join("\n\n");
    }),
  );

  cached = [
    `# TEAM CONTEXT (authoritative notes from the owner: team, plans, tools, decisions)\n${team}`,
    history ? `# PROJECT HISTORY (summary of the team's AI-assisted build sessions: what was built, why, decisions, status, open tasks)\n${history}` : "",
    webBrief ? `# WEB BRIEF (recent outside facts, auto-updated)\n${webBrief}` : "",
    `# GITHUB REPOS (${repos.length}): ${repos.join(", ")}`,
    ...sections,
  ].filter(Boolean).join("\n\n");
  builtAt = Date.now();
  return cached;
}
