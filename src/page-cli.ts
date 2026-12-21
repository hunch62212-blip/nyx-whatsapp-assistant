import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "nyx-page-cli-"));
process.env.DATA_DIR = dir;

const { hardSignals, scanImportance, verdictToAction } = await import("./importance.js");
const { decidePage, pagingConfig, topicKeyFor } = await import("./paging.js");
const { buildNtfyRequest, pushUrgent } = await import("./notify.js");

const args = process.argv.slice(2);
const has = (flag: string) => args.includes(flag);
const val = (flag: string, def: string) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : def;
};
const positional = args.filter((a, i) => !a.startsWith("--") && (i === 0 || !["--msg", "--name", "--role"].includes(args[i - 1])));

const text = val("--msg", positional.join(" ") || "hey boss practice got moved to 4:30 today need a ride");
const name = val("--name", "Coach Sam");
const role = val("--role", "team");
const quietFlag = has("--quiet");
const ownerActiveFlag = has("--owner-active");
const afterCallFlag = has("--after-call");
const doPush = has("--push");

try {
  const sig = hardSignals(text);
  const verdict = await scanImportance({
    name,
    role,
    texts: [text],
    ping: text,
    chatTail: "",
    ownerState: ownerActiveFlag ? "active recently" : "away",
  });
  const action = verdictToAction(verdict, sig);

  const cfg = pagingConfig();
  if (quietFlag) cfg.quiet = ["00:00", "23:59"];
  else if (args.includes("--no-quiet")) cfg.quiet = null;

  const now = Date.now();
  const state = {
    pages: afterCallFlag
      ? [{
          id: "pg_prev",
          topicKey: "person:other",
          source: "person" as const,
          urgency: "high" as const,
          summary: "earlier page",
          state: "pushed" as const,
          createdAt: now - 5 * 60_000,
          pushedAt: now - 5 * 60_000,
          notes: [],
        }]
      : [],
    lastPushAt: afterCallFlag ? now - 5 * 60_000 : 0,
    pushesToday: { day: new Date(now).toLocaleDateString("en-CA", { timeZone: cfg.tz }), n: afterCallFlag ? 1 : 0 },
    ownerLastActiveAt: ownerActiveFlag ? now - 60_000 : 0,
    pausedUntil: 0,
  };

  const urgency = sig.emergency ? "emergency" : (verdict?.urgency ?? "normal");
  const summary = verdict?.summary_for_owner || text.slice(0, 200);
  const decision = action === "decline"
    ? { kind: "decline" as const, reason: "importance declined" }
    : decidePage(
        state,
        {
          topicKey: topicKeyFor("person", "cli-user", text),
          source: "person",
          requester: "cli-user",
          requesterName: name,
          urgency,
          summary,
        },
        now,
        cfg,
      );

  const ntfyReq = buildNtfyRequest(process.env.NTFY_TOPIC || "demo-topic", `PAGE from ${name}`, summary);

  console.log("signals:", sig);
  console.log("verdict:", verdict ?? "(unavailable / no GEMINI_API_KEY)");
  console.log("action:", action);
  console.log("decision:", decision);
  console.log("ntfyRequest:", { url: ntfyReq.url, headers: ntfyReq.init.headers, body: ntfyReq.init.body });

  if (doPush && decision.kind === "push") {
    console.log("pushResult:", await pushUrgent(`PAGE from ${name}`, summary));
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
