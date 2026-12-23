import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { WakeElection, parseClaim } from "./wake.js";

const now = () => new Promise((r) => setImmediate(r));

test("the clearest device wins, whichever claimed first", async () => {
  for (const order of [["phone", "mac"], ["mac", "phone"]]) for (const best of order) {
    const e = new WakeElection();
    e.here("mac"); e.here("phone");
    const r = await Promise.all(order.map((d) => e.claim({ device: d, clarity: d === best ? 30 : 12 })));
    assert.deepEqual(order.filter((_, i) => r[i]), [best]);
  }
});

test("alone, it wins at once; with another device listening it waits a second for it", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  try {
    const e = new WakeElection();
    assert.equal(await e.claim({ device: "phone", clarity: 5 }), true);
    mock.timers.tick(10_000);
    e.here("mac");
    let won: boolean | undefined;
    void e.claim({ device: "phone", clarity: 5 }).then((w) => { won = w; });
    await now(); assert.equal(won, undefined);
    mock.timers.tick(1000); await now(); assert.equal(won, true);
    assert.equal(await e.claim({ device: "mac", clarity: 99 }), false, "too late: the phone is already answering");
    assert.equal(await e.claim({ device: "phone", clarity: 1 }), true, "the winner may be called again");
    mock.timers.tick(10_000);
    e.here("mac", false);
    assert.equal(await e.claim({ device: "phone", clarity: 5 }), true, "a paused Mac is not waited for");
  } finally { mock.timers.reset(); }
});

test("the device he is already talking with keeps the conversation", async () => {
  const e = new WakeElection();
  e.here("mac"); e.here("phone");
  const phone = e.claim({ device: "phone", clarity: 40 });
  assert.equal(await e.claim({ device: "mac", clarity: 3, active: true }), true);
  assert.equal(await phone, false);
});

test("bad claims are refused", () => {
  assert.equal(parseClaim({ clarity: 3 }), undefined);
  assert.deepEqual(parseClaim({ device: " mac ", clarity: "x" }), { device: "mac", clarity: 0, active: false });
});
