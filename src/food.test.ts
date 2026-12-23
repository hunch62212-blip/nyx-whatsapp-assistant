import assert from "node:assert/strict";
import { test } from "node:test";
import { nagText, owed, quiet, saveFood } from "./food.js";

const t = (h: number, m = 0) => new Date(2026, 11, 22, h, m).getTime();

test("a meal is owed from its due time until something is logged for it", () => {
  assert.deepEqual(owed(t(9, 59), []), []);
  assert.deepEqual(owed(t(10), []), ["breakfast"]);
  assert.deepEqual(owed(t(12), [t(8)]), []);
  assert.deepEqual(owed(t(15), [t(8)]), ["lunch"]);
  assert.deepEqual(owed(t(15), [t(12, 30)]), [], "a later log also settles the missed breakfast");
  assert.deepEqual(owed(t(21), [t(12, 30)]), ["dinner"]);
  assert.deepEqual(owed(t(21), [t(20) - 24 * 3600_000]), ["breakfast", "lunch", "dinner"], "yesterday does not count");
  assert.deepEqual(owed(t(10), [t(23)]), ["breakfast"], "a meal dated later today does not count");
});

test("it rests at night", () => {
  assert.ok(quiet(t(23)) && quiet(t(6)) && !quiet(t(12)) && !quiet(t(22, 29)));
});

test("the phone's report replaces the log, and junk is ignored", () => {
  assert.deepEqual(saveFood([t(8), "x", 5], t(11))?.owed, []);
  assert.deepEqual(saveFood([], t(11))?.owed, ["breakfast"]);
  assert.equal(saveFood("no", t(11)), undefined);
  assert.match(nagText(["lunch"], t(15), 0), /lunch.*haven't heard/s);
});
