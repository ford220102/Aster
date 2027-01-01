import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
const source = readFileSync(new URL("./eaNativeAlternative.ts", import.meta.url), "utf8").replace(/^import.*\n/m, "");
const api = Function(stripTypeScriptTypes(source).replace(/^export /gm, "") + "\nreturn {hasNativeSteamAlternative,nativeSteamAlternative,nativeSteamAlternativePlan: typeof nativeSteamAlternativePlan === 'function' ? nativeSteamAlternativePlan : undefined};")();
const ea = { source:"ea", sourceId:"Origin.OFR.50.0005734" };
const steam = { source:"steam", id:"steam:3354750",sourceId:"3354750",steamAppId:3354750 };
test("Only exact verified and owned Steam edition is an alternative", () => {
  assert.equal(api.nativeSteamAlternative(ea,[steam]),steam);
  assert.equal(api.nativeSteamAlternative(ea,[]),undefined);
  assert.equal(api.nativeSteamAlternative(ea,[{...steam,steamLicenseRevoked:true}]),undefined);
  assert.equal(api.nativeSteamAlternative({...ea,sourceId:"other"},[steam]),undefined);
  assert.equal(api.nativeSteamAlternative(ea,[{...steam,source:"ea"}]),undefined);
  assert.equal(api.nativeSteamAlternative(ea,[{...steam,sourceId:"123"}]),undefined);
});
test("Alternative opens Aster details rather than launching an external app", () => {
 const ui=readFileSync(new URL("./components/ClientInstallPrompt.tsx",import.meta.url),"utf8");
 assert.match(ui,/openGameDetails\(latest.game\)/);
 assert.match(ui,/if \(latest.install\) void launchFromDetails\(latest.game\)/);
 assert.match(ui,/if \(!allowed && hasNativeSteamAlternative\(game\)\)/);
});

test("The verified free Steam edition opens installation choices only when needed", () => {
  const plan = api.nativeSteamAlternativePlan;
  assert.deepEqual(plan(ea,[steam],{}),{game:steam,install:true});
  const installed = {...steam,installed:true};
  assert.deepEqual(plan(ea,[installed],{}),{game:installed,install:false});
  assert.deepEqual(plan(ea,[steam],{[steam.id]:{state:"downloading"}}),{game:steam,install:false});
  assert.equal(plan(ea,[{...steam,steamLicenseRevoked:true}],{}),undefined);
  assert.equal(plan({...ea,sourceId:"unverified"},[steam],{}),undefined);
});
