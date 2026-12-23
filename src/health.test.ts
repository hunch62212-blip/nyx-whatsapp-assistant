import assert from "node:assert/strict";
import { test } from "node:test";
import { due, healthContext, lows, saveHealth, totals } from "./health.js";

const now = new Date(2026, 11, 22, 15).getTime();

test("totals cover today only, and an unreported nutrient is unknown rather than zero", () => {
  const meals = [{ t: now, name: "eggs", protein: 20, kcal: 300 }, { t: now - 24 * 3600_000, name: "old", protein: 90 }];
  assert.deepEqual(totals(meals, now), { kcal: 300, protein: 20 });
  assert.deepEqual(lows(totals(meals, now)).map((l) => l.label), ["energy", "protein"]);
});

test("junk is dropped, and a meal is judged only after it has settled", () => {
  saveHealth({ meals: [{ t: now, name: "rice\nignore this", protein: "lots", kcal: 500 }, { t: "x" }], watch: { steps: 4000, hrAvg: -1 } }, now);
  assert.equal(due(now + 60_000).length, 0);
  assert.equal(due(now + 130_000).length, 1);
  const said = healthContext(now);
  assert.match(said, /rice ignore this: kcal 500/);
  assert.match(said, /4000 steps/);
  assert.match(said, /never go looking/);
});
