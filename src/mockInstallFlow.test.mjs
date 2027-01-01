import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
const source = readFileSync(new URL("./mock.ts", import.meta.url), "utf8");
const method = (name, next, env) => {
  const start = source.indexOf("  async " + name + "(");
  const end = source.indexOf("  async " + next + "(", start);
  assert.ok(start >= 0 && end > start);
  return Function(...Object.keys(env), "return " + stripTypeScriptTypes("({" + source.slice(start,end) + "})") + "[" + JSON.stringify(name) + "];")(...Object.values(env));
};
const steam = { id: "steam:730", source: "steam", installed: false, sizeBytes: 40 * 1024 ** 3 };
const ea = { id: "ea:123", source: "ea", installed: false };
const env = { games: [steam, ea], catalog: [], settings: {}, location: {search: "?mockStores=1"}, wait: async () => {}, requireMockInstallAccount: () => {} };
test("Steam preview opens installation options for a library game", async () => {
  const options = await method("storeInstallOptions", "installLocationSpace", env)(steam.id, "pl-PL");
  assert.ok(options.steamLibraries?.length >= 1);
  assert.equal(options.steamLibraries.find(x => x.isDefault)?.location, options.location);
  assert.equal(options.sizeBytes, steam.sizeBytes);
});
test("Steam preview simulates progress without requiring a launcher", async () => {
  const events = [], ticks = [];
  const install = method("installGame", "cancelInstall", {...env, window: {}, installing: new Set(), emit: (name, data) => events.push(data), setInterval: fn => { ticks.push(fn); return 1; },clearInterval: () => {}, setTimeout: fn => fn() });
  await install(steam.id, undefined, {location: "D:\\SteamLibrary"});
  for(let i=0;i<34;i++) ticks[0]();
  assert.equal(events.at(-1).state,"done");
  assert.equal(events.at(-1).id,steam.id);
});
test("EA installs never pretend to be native in preview", async () => {
  const options = method("storeInstallOptions", "installLocationSpace", env);
  await assert.rejects(() => options(ea.id,"pl-PL"));
});

test("preview account access is checked by both install entry points", async () => {
  const blocked = {...env, requireMockInstallAccount: () => { throw new Error("Sign in required"); }};
  await assert.rejects(() => method("storeInstallOptions", "installLocationSpace", blocked)(steam.id,"pl-PL"), /Sign in required/);
  await assert.rejects(() => method("installGame", "cancelInstall", {...blocked, window: {}, installing: new Set(), emit: () => {}, setInterval: () => 1})(steam.id), /Sign in required/);
});
