import assert from "node:assert/strict";
import test from "node:test";
import { padTypeChoice, resolvePadType, updatePadType } from "./padType.ts";
test("no profile or invalid setting keeps Xbox One", () => {
  for (const value of [undefined, null, "", "invalid", 1, {}]) {
    assert.equal(padTypeChoice(value), "default");
    assert.equal(resolvePadType(undefined, value), "xboxone");
  }
});
test("global 360 applies to all unconfigured games", () => {
  for (const fallback of ["xboxone", "xbox360"]) {
    assert.equal(resolvePadType(undefined, fallback), fallback);
    assert.equal(resolvePadType("unspecified", fallback), fallback);
  }
});
test("old 360 choices and new explicit One choices override global", () => {
  for (const fallback of [undefined, "xboxone", "xbox360"]) {
    assert.equal(resolvePadType("xbox360", fallback), "xbox360");
    assert.equal(resolvePadType("xboxone", fallback), "xboxone");
  }
});
test("returning a game to default preserves other choices and original map", () => {
  const saved = { one: "xboxone", classic: "xbox360" };
  const changed = updatePadType(saved, "one", "default");
  assert.deepEqual(changed, { classic: "xbox360" });
  assert.deepEqual(saved, { one: "xboxone", classic: "xbox360" });
  assert.deepEqual(updatePadType(changed, "different", "xboxone"), { classic: "xbox360", different: "xboxone" });
});
test("new maps serialize, including a hostile key without prototype mutation", () => {
  const map = updatePadType(undefined, "__proto__", "xbox360");
  assert.equal(Object.getPrototypeOf(map), Object.prototype);
  assert.equal(Object.hasOwn(map, "__proto__"), true);
  assert.equal(JSON.parse(JSON.stringify(map)).__proto__, "xbox360");
  assert.equal(Object.hasOwn(updatePadType(map, "__proto__", "default"), "__proto__"), false);
});
