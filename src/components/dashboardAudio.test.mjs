import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dashboardAudioTarget, sameDashboardAudioTarget, dashboardAudioResult, dashboardAudioWrite } from "./dashboardAudio.ts";
const selected = { handle: 42, pid: 51, created: "12345678901234567" };
const level = { level: 20, token: "ab".repeat(32) };
test("only exact visible Windows identity is eligible; synthetic cards and missing birth are refused", () => {
  assert.deepEqual(dashboardAudioTarget(selected), selected);
  for (const change of [{ home:true }, { youtube:true }, { handle:0 }, { pid:0 }, { pid:4294967296 },
    { created:undefined }, { created:"0" }, { created:12345678901234567 }, { handle:Infinity }])
    assert.equal(dashboardAudioTarget({ ...selected, ...change }), null);
});
test("stale handle, recycled PID or changed creation string cannot follow selected volume panel", () => {
  assert.equal(sameDashboardAudioTarget(selected, selected), true);
  for (const change of [{ handle:43 }, { pid:52 }, { created:"12345678901234568" }])
    assert.equal(sameDashboardAudioTarget(selected, { ...selected,...change }), false);
  assert.equal(sameDashboardAudioTarget(selected,null), false);
});
test("only complete validated session responses enable a write", () => {
  assert.deepEqual(dashboardAudioResult(level),level);
  for (const result of [null, {}, {level:-1,token:level.token}, {level:101,token:level.token},
    {level:20,token:"bad"}, {level:20,token:level.token.toUpperCase()}, {level:NaN,token:level.token}])
    assert.equal(dashboardAudioResult(result),null);
});
test("write transports frozen identity and session token, not a global endpoint or ambiguous app", () => {
  assert.deepEqual(dashboardAudioWrite(selected,level,25),{...selected,token:level.token,level:25});
  assert.equal(dashboardAudioWrite(selected,null,25),null);
  for (const value of [-1,101,NaN,20,20.5]) assert.equal(dashboardAudioWrite(selected,level,value),null);
});
test("active panel disables slider through initial read and each in-flight adjustment; stale replies invalidate", () => {
  const source = readFileSync(new URL("./DashboardAppVolume.tsx",import.meta.url),"utf8");
  assert.match(source,/disabled=\{!state \|\| pending\}/);
  assert.match(source,/if \(!live\.current \|\| busy\.current\) return;/);
  assert.match(source,/next\?\.token === args\.token \? next : null/);
  assert.match(source,/if \(!live\.current \|\| request !== serial\.current\) return;/);
  assert.doesNotMatch(source,/set_volume|setVolume\(/);
});
