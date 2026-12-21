import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { decidePage, inQuiet, pagingConfig, recoverBootState, topicKeyFor, type PagingConfig, type PagingState } from "./paging.js";

const baseCfg = (over: Partial<PagingConfig> = {}): PagingConfig => ({
  cooldownMs: 30 * 60_000,
  maxPerDay: 3,
  topicTtlMs: 6 * 3_600_000,
  ownerActiveMs: 10 * 60_000,
  quiet: ["00:30", "13:00"],
  tz: "America/Chicago",
  enabled: true,
  dryRun: false,
  ...over,
});

const emptyState = (over: Partial<PagingState> = {}): PagingState => ({
  pages: [],
  lastPushAt: 0,
  pushesToday: { day: "", n: 0 },
  ownerLastActiveAt: 0,
  pausedUntil: 0,
  ...over,
});

describe("inQuiet", () => {
  it("handles same-day window in timezone", () => {
    // 2026-06-01 07:00 America/Chicago (CDT = UTC-5) = 12:00 UTC
    const morning = Date.UTC(2026, 5, 1, 12, 0);
    // 2026-06-01 15:00 America/Chicago = 20:00 UTC
    const afternoon = Date.UTC(2026, 5, 1, 20, 0);
    assert.equal(inQuiet(morning, ["00:30", "13:00"], "America/Chicago"), true);
    assert.equal(inQuiet(afternoon, ["00:30", "13:00"], "America/Chicago"), false);
  });

  it("handles midnight wrap", () => {
    // 23:30 UTC vs 02:00 UTC vs 12:00 UTC
    assert.equal(inQuiet(Date.UTC(2026, 5, 1, 23, 30), ["23:00", "07:00"], "UTC"), true);
    assert.equal(inQuiet(Date.UTC(2026, 5, 1, 2, 0), ["23:00", "07:00"], "UTC"), true);
    assert.equal(inQuiet(Date.UTC(2026, 5, 1, 12, 0), ["23:00", "07:00"], "UTC"), false);
  });
});

describe("decidePage", () => {
  const awake = Date.UTC(2026, 5, 1, 20, 0); // 15:00 CDT

  it("pushes first request and merges second request 1s later from different person", () => {
    const cfg = baseCfg();
    const s = emptyState();
    const d1 = decidePage(s, { topicKey: topicKeyFor("person", "u1", "a"), source: "person", urgency: "high", summary: "need ride" }, awake, cfg);
    assert.equal(d1.kind, "push");

    s.pages.push({
      id: "p1",
      topicKey: "person:u1",
      source: "person",
      urgency: "high",
      summary: "need ride",
      state: "pushed",
      createdAt: awake,
      pushedAt: awake,
      notes: [],
    });
    const d2 = decidePage(s, { topicKey: topicKeyFor("person", "u2", "b"), source: "person", urgency: "high", summary: "bus late" }, awake + 1000, cfg);
    assert.deepEqual(d2, { kind: "merge", intoId: "p1", reason: "global cooldown" });
  });

  it("merges same topic within TTL and drops past 5 notes", () => {
    const cfg = baseCfg();
    const s = emptyState({
      pages: [{
        id: "p1",
        topicKey: "person:u1",
        source: "person",
        urgency: "normal",
        summary: "initial",
        state: "messaged",
        createdAt: awake - 60_000,
        notes: ["1", "2", "3", "4", "5"],
      }],
    });
    const drop = decidePage(s, { topicKey: "person:u1", source: "person", urgency: "high", summary: "6th" }, awake, cfg);
    assert.equal(drop.kind, "drop");

    s.pages[0].notes = ["1"];
    const merge = decidePage(s, { topicKey: "person:u1", source: "person", urgency: "high", summary: "2nd" }, awake, cfg);
    assert.deepEqual(merge, { kind: "merge", intoId: "p1", reason: "same topic" });
  });

  it("enforces daily cap", () => {
    const cfg = baseCfg({ maxPerDay: 3 });
    const day = new Date(awake).toLocaleDateString("en-CA", { timeZone: cfg.tz });
    const s = emptyState({ pushesToday: { day, n: 3 } });
    const d = decidePage(s, { topicKey: "person:u1", source: "person", urgency: "emergency", summary: "hurt" }, awake, cfg);
    assert.equal(d.kind, "message");
  });

  it("messages on quiet+high, pushes on quiet+emergency", () => {
    const cfg = baseCfg();
    const quietTime = Date.UTC(2026, 5, 1, 12, 0); // 07:00 CDT
    const s = emptyState();
    const dHigh = decidePage(s, { topicKey: "person:u1", source: "person", urgency: "high", summary: "practice moved" }, quietTime, cfg);
    assert.equal(dHigh.kind, "message");
    const dEmerg = decidePage(s, { topicKey: "person:u2", source: "person", urgency: "emergency", summary: "hospital" }, quietTime, cfg);
    assert.equal(dEmerg.kind, "push");
  });

  it("messages when paused even on emergency", () => {
    const cfg = baseCfg();
    const s = emptyState({ pausedUntil: awake + 3600_000 });
    const d = decidePage(s, { topicKey: "person:u1", source: "person", urgency: "emergency", summary: "911" }, awake, cfg);
    assert.equal(d.kind, "message");
  });
});

describe("recoverBootState", () => {
  it("marks records stuck in pushed without pushedAt as failed", () => {
    const now = Date.UTC(2026, 5, 1, 20, 0);
    const s = emptyState({
      pages: [
        { id: "stuck", topicKey: "person:u1", source: "person", urgency: "high", summary: "crash", state: "pushed", createdAt: now - 5000, notes: [] },
        { id: "done", topicKey: "person:u2", source: "person", urgency: "high", summary: "ok", state: "pushed", createdAt: now - 10000, pushedAt: now - 9500, notes: [] },
      ],
    });
    const { state, changed } = recoverBootState(s, now);
    assert.equal(changed, true);
    assert.equal(state.pages[0].state, "failed");
    assert.equal(state.pages[1].state, "pushed");
  });
});

describe("pagingConfig", () => {
  it("parses defaults cleanly", () => {
    const cfg = pagingConfig({});
    assert.equal(cfg.enabled, true);
    assert.equal(cfg.maxPerDay, 3);
    assert.deepEqual(cfg.quiet, ["00:30", "13:00"]);
  });
});
