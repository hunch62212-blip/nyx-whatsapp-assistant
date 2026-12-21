const API = "https://api.github.com";

function headers() {
  const h: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "whatsapp-repo-agent",
  };
  if (process.env.GITHUB_TOKEN) h.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  return h;
}

const defaultRepo = () => {
  const r = process.env.GITHUB_REPO;
  if (!r) throw new Error("GITHUB_REPO is not set");
  return r;
};

async function gh(path: string, accept?: string) {
  const res = await fetch(`${API}${path}`, {
    headers: { ...headers(), ...(accept ? { Accept: accept } : {}) },
  });
  if (!res.ok) throw new Error(`GitHub ${res.status} on ${path}: ${(await res.text()).slice(0, 200)}`);
  return res;
}

const clip = (s: string, n = 12000) => (s.length > n ? s.slice(0, n) + "\n…[truncated]" : s);

export async function repoOverview(r = defaultRepo()) {
  const info = await (await gh(`/repos/${r}`)).json();
  let readme = "";
  try {
    readme = await (await gh(`/repos/${r}/readme`, "application/vnd.github.raw+json")).text();
  } catch {}
  return clip(
    JSON.stringify(
      {
        name: info.full_name,
        description: info.description,
        language: info.language,
        default_branch: info.default_branch,
        updated_at: info.updated_at,
        open_issues: info.open_issues_count,
      },
      null,
      2,
    ) + `\n\nREADME:\n${readme}`,
  );
}

export async function listCommits(args: { author?: string; since?: string; path?: string; limit?: number }, r = defaultRepo()) {
  const q = new URLSearchParams({ per_page: String(Math.min(args.limit ?? 20, 50)) });
  if (args.author) q.set("author", args.author);
  if (args.since) q.set("since", args.since);
  if (args.path) q.set("path", args.path);
  const commits = await (await gh(`/repos/${r}/commits?${q}`)).json();
  return JSON.stringify(
    commits.map((c: any) => ({
      sha: c.sha.slice(0, 7),
      date: c.commit.author.date,
      author: c.author?.login ?? c.commit.author.name,
      message: c.commit.message.split("\n")[0],
    })),
    null,
    2,
  );
}

export async function getCommit(sha: string, r = defaultRepo()) {
  const c = await (await gh(`/repos/${r}/commits/${sha}`)).json();
  const files = (c.files ?? []).slice(0, 15).map((f: any) => `--- ${f.filename} (+${f.additions}/-${f.deletions})\n${(f.patch ?? "").slice(0, 1500)}`);
  return clip(`${c.commit.message}\n\n${files.join("\n")}`);
}

export async function listPulls(state: "open" | "closed" | "all" = "all", limit = 15, r = defaultRepo()) {
  const prs = await (await gh(`/repos/${r}/pulls?state=${state}&per_page=${Math.min(limit, 30)}`)).json();
  return JSON.stringify(
    prs.map((p: any) => ({
      number: p.number,
      title: p.title,
      state: p.state,
      merged: !!p.merged_at,
      author: p.user.login,
      updated_at: p.updated_at,
    })),
    null,
    2,
  );
}

export async function listIssues(state: "open" | "closed" | "all" = "open", limit = 15, r = defaultRepo()) {
  const items = await (await gh(`/repos/${r}/issues?state=${state}&per_page=${Math.min(limit, 30)}`)).json();
  return JSON.stringify(
    items
      .filter((i: any) => !i.pull_request)
      .map((i: any) => ({ number: i.number, title: i.title, state: i.state, labels: i.labels.map((l: any) => l.name) })),
    null,
    2,
  );
}

export async function readFile(path: string, r = defaultRepo()) {
  const res = await gh(`/repos/${r}/contents/${encodeURI(path)}`);
  const data = await res.json();
  if (Array.isArray(data)) return data.map((e: any) => `${e.type}\t${e.path}`).join("\n");
  return clip(Buffer.from(data.content, "base64").toString("utf8"));
}

export async function searchCode(query: string, r = defaultRepo()) {
  const res = await (await gh(`/search/code?q=${encodeURIComponent(`${query} repo:${r}`)}&per_page=10`)).json();
  return JSON.stringify(res.items.map((i: any) => ({ path: i.path })), null, 2);
}

/** The owner's repos, most recently pushed first. Private repos only if INCLUDE_PRIVATE=true. */
export async function listMyRepos(max = 8): Promise<string[]> {
  const includePrivate = process.env.INCLUDE_PRIVATE === "true";
  const extra = (process.env.EXTRA_REPOS ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  let mine: string[] = [];
  try {
    const q = process.env.GITHUB_TOKEN
      ? "/user/repos?sort=pushed&per_page=30&affiliation=owner"
      : `/users/${process.env.GITHUB_USER}/repos?sort=pushed&per_page=30`;
    const repos = await (await gh(q)).json();
    mine = repos.filter((x: any) => !x.fork && (includePrivate || !x.private)).map((x: any) => x.full_name);
  } catch {}
  const primary = process.env.GITHUB_REPO ? [process.env.GITHUB_REPO] : [];
  return [...new Set([...primary, ...extra, ...mine])].slice(0, max);
}
