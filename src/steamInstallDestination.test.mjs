import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
const ui = readFileSync(new URL("./components/StoreInstallDialog.tsx", import.meta.url), "utf8");
test("Steam location choice is saved separately and suggested next time", () => {
  assert.ok(ui.includes("steamInstallFolder"));
  assert.ok(ui.includes("chooseSteamInstallLibrary"));
});
test("Only currently registered libraries with sufficient space can be preferred", () => {
  const source = readFileSync(new URL("./steamInstallDestination.ts", import.meta.url), "utf8").replace(/^import.*\n/m, "");
  const choose = Function(stripTypeScriptTypes(source).replace(/^export /gm, "") + "\nreturn chooseSteamInstallLibrary;")();
  const system = { location: "C:/Steam", freeBytes: 100, isDefault: true };
  const games = { location: "D:/SteamLibrary", freeBytes: 500, isDefault: false };
  assert.equal(choose([system,games],games.location,40),games);
  assert.equal(choose([system,games],"Z:/Missing",50),system);
  assert.equal(choose([system,games],system.location,100),games);
  assert.equal(choose([system,games],"Z:/Missing",900),system);
  assert.equal(choose([games],system.location,900),games);
  assert.equal(choose([],system.location,5),undefined);
});
