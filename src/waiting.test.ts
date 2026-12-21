import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { canPing, dueOffers, type WaitCfg, type Waiting, type WaitingState } from "./waiting.js";

const cfg: WaitCfg = {
  offerAfterMs: 5 * 60_000,
  offerTtlMs: 30 * 60_000,
  maxPingsPerDay: 2,
  mutedChats: ["muted@g.us"],
};

const mkWait = (over: Partial<Waiting> = {}): Waiting => ({
  key: "c1|u1",
  chat: "c1",
  uid: "u1",
  name: "Alex",
  role: "team",
  since: 1_000_000,
  texts: ["hey boss"],
  kind: "owner_addressed",
  ...over,
});

describe("dueOffers", () => {
  it("offers after 5 minutes when not muted and under offer caps", () => {
    const now = 1_000_000 + 5 * 60_000;
    const s: WaitingState = {
      open: {
        "c1|u1": mkWait(),
        "c2|u2": mkWait({ key: "c2|u2", chat: "c2", uid: "u2", since: now - 60_000 }),
        "muted@g.us|u3": mkWait({ key: "muted@g.us|u3", chat: "muted@g.us", uid: "u3" }),
      },
      perUser: {},
    };
    const due = dueOffers(s, now, cfg);
    assert.equal(due.length, 1);
    assert.equal(due[0].uid, "u1");
  });

  it("blocks offers within 2h or >=3 in 24h", () => {
    const now = 10_000_000;
    const w = mkWait({ since: now - 10 * 60_000 });
    const s1: WaitingState = {
      open: { [w.key]: w },
      perUser: { u1: { offers: [now - 60 * 60_000], pings: [] } },
    };
    assert.equal(dueOffers(s1, now, cfg).length, 0);

    const s2: WaitingState = {
      open: { [w.key]: w },
      perUser: { u1: { offers: [now - 3 * 3_600_000, now - 6 * 3_600_000, now - 9 * 3_600_000], pings: [] } },
    };
    assert.equal(dueOffers(s2, now, cfg).length, 0);
  });
});

describe("canPing", () => {
  it("enforces open offer, expiry, and daily ping limit", () => {
    const now = 5_000_000;
    const s: WaitingState = {
      open: {
        "c1|u1": mkWait({ offeredAt: now - 60_000, expiresAt: now + 60_000 }),
        "c1|u2": mkWait({ key: "c1|u2", uid: "u2", offeredAt: now - 120_000, expiresAt: now - 1000 }),
      },
      perUser: {
        u1: { offers: [now - 60_000], pings: [now - 30_000] },
        u3: { offers: [], pings: [now - 1000, now - 2000] },
      },
    };
    assert.equal(canPing(s, "u1", "c1", now, cfg).ok, true);
    assert.deepEqual(canPing(s, "u2", "c1", now, cfg), { ok: false, why: "expired" });
    assert.deepEqual(canPing(s, "nobody", "c1", now, cfg), { ok: false, why: "no_offer" });

    s.perUser.u1.pings.push(now - 10_000);
    assert.deepEqual(canPing(s, "u1", "c1", now, cfg), { ok: false, why: "limit" });
  });
});
