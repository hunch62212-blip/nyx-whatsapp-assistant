import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseSportsyou, sportsyouContext, type SyCache } from "./sportsyou.js";

describe("sportsyouContext", () => {
  const now = 1_000_000_000;
  const staleMs = 180 * 60_000;

  const sample: SyCache = {
    fetchedAt: now - 5 * 60_000,
    ok: true,
    signedIn: true,
    events: [{ id: "1", title: "Varsity Practice", start: "4:30 PM", kind: "practice" }],
    scores: [{ id: "s1", date: "May 1", opponent: "Eagles", us: 3, them: 1, result: "W" }],
    posts: [{ id: "p1", author: "Coach", at: "Today", text: "Secret team post about captain vote" }],
  };

  it("returns exact unavailable string when signed out or stale", () => {
    assert.equal(
      sportsyouContext(undefined, now, "owner", staleMs),
      "SPORTSYOU: unavailable (signed out). Say you can't check SportsYou right now. Do NOT answer from memory, older info, or web search.",
    );
    assert.equal(
      sportsyouContext({ ...sample, signedIn: false }, now, "team", staleMs),
      "SPORTSYOU: unavailable (signed out). Say you can't check SportsYou right now. Do NOT answer from memory, older info, or web search.",
    );
    const staleCtx = sportsyouContext({ ...sample, fetchedAt: now - 4 * 3_600_000 }, now, "family", staleMs);
    assert.equal(
      staleCtx,
      "SPORTSYOU: unavailable (last good update 4h ago). Say you can't check SportsYou right now. Do NOT answer from memory, older info, or web search.",
    );
  });

  it("enforces visibility: team sees events+scores never posts, other sees events only, owner sees all", () => {
    const ownerCtx = sportsyouContext(sample, now, "owner", staleMs);
    assert.match(ownerCtx, /Varsity Practice/);
    assert.match(ownerCtx, /Eagles/);
    assert.match(ownerCtx, /Secret team post/);

    const famCtx = sportsyouContext(sample, now, "family", staleMs);
    assert.match(famCtx, /Varsity Practice/);
    assert.match(famCtx, /Eagles/);
    assert.doesNotMatch(famCtx, /Secret team post/);

    const teamCtx = sportsyouContext(sample, now, "team", staleMs);
    assert.match(teamCtx, /Varsity Practice/);
    assert.match(teamCtx, /Eagles/);
    assert.doesNotMatch(teamCtx, /Secret team post/);

    const otherCtx = sportsyouContext(sample, now, "other", staleMs);
    assert.match(otherCtx, /Varsity Practice/);
    assert.doesNotMatch(otherCtx, /Eagles/);
    assert.doesNotMatch(otherCtx, /Secret team post/);
  });
});

describe("parseSportsyou", () => {
  it("tolerates unknown shapes and preserves raw text", () => {
    assert.deepEqual(parseSportsyou(null), { events: [], scores: [], posts: [], raw: [] });
    const parsed = parseSportsyou({
      sections: [
        { section: "calendar", text: "Practice at 5:00 PM\n\nGame vs Tigers 4-2 W" },
        { section: "feed", text: "Coach Smith\nBring water bottles tomorrow" },
      ],
    });
    assert.ok(parsed.raw && parsed.raw.length === 2);
    assert.ok(parsed.events.length >= 1);
    assert.ok(parsed.scores.length >= 1);
    assert.ok(parsed.posts.length >= 1);
  });
});
