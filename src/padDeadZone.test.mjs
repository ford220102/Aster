import assert from "node:assert/strict";
import test from "node:test";
import { deadZonePercent } from "./padDeadZone.ts";
test("valid integral preferences 0–50 are preserved exactly", () => {
  for (let value = 0; value <= 50; value++) assert.equal(deadZonePercent(value), value);
});
test("invalid inputs do not modify passthrough behavior", () => {
  for (const value of [-1, 51, 10.1, null, undefined, "30", [], {}, NaN, Infinity]) assert.equal(deadZonePercent(value), 0);
});
