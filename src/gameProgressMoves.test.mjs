import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { gameProgressCollections } from "./gameProgress.ts";

// Exercise the exact production function, not a second model of the refresh.
// Only the surrounding settings queue, API and Zustand set() boundary are mocked.
const source = readFileSync(new URL("./store.ts", import.meta.url), "utf8");
const start = source.indexOf("export async function readMovedGames() {");
const end = source.indexOf("\n// Serialize a commit", start);
assert.ok(start >= 0 && end > start);
const makeRefresh = new Function("api", "set", "refreshLibrary", "previousSave",
  "let settingsSave = previousSave; " + source.slice(start, end).replace(/^export /, "") + "\nreturn readMovedGames;");

function harness(local, backend, previous = Promise.resolve()) {
  let settings = local;
  const trace = [];
  const readMovedGames = makeRefresh({ getSettings: async () => { trace.push("api"); return backend; } },
    update => { settings = { settings, ...update({ settings }) }.settings; trace.push("set"); },
    async () => { trace.push("library"); }, previous);
  return { readMovedGames, get settings() { return settings; }, trace };
}

test("joined duplicate's manual status is immediately visible on surviving game after the saved move", async () => {
  const previous = { custom: true, aster: { gameProgress: { "custom:emu-2": "paused", "steam:10": "completed" }, other: 42 } };
  const backend = { aster: { gameProgress: { "custom:emu-1": "paused", "steam:10": "completed" }, emulation: { moved: true } } };
  const h = harness(previous, backend);
  await h.readMovedGames();
  assert.deepEqual(h.settings.aster.gameProgress, backend.aster.gameProgress);
  assert.equal(h.settings.aster.other, 42);
  assert.deepEqual(gameProgressCollections([{id:"custom:emu-1"}],h.settings.aster.gameProgress,"emulation:").map(x=>x.id), ["emulation:progress:paused"]);
  assert.deepEqual(h.trace,["api","set","library"]);
  assert.equal(previous.aster.gameProgress["custom:emu-2"],"paused");
});

test("saved surviving-game decision wins over removed duplicate and keeps unrelated metadata", async () => {
  const h = harness({ aster: { gameProgress: { "custom:a": "playing", "custom:b": "backlog" }, wishlist: {x:1} } },
    { aster: { gameProgress: { "custom:a": "playing" } } });
  await h.readMovedGames();
  assert.deepEqual(h.settings.aster.gameProgress,{"custom:a":"playing"});
  assert.deepEqual(h.settings.aster.wishlist,{x:1});
});

test("wait for prior settings save and accept old backend profiles without invented game status", async () => {
  let release;
  const prior = new Promise(resolve=>{ release=resolve; });
  const h = harness({ aster: { gameProgress: { old: "backlog" }, preferences: true } },{ aster: {} },prior);
  const work=h.readMovedGames();
  await Promise.resolve();
  assert.deepEqual(h.trace,[]);
  release(); await work;
  assert.equal(h.settings.aster.gameProgress,undefined);
  assert.equal(h.settings.aster.preferences,true);
  assert.deepEqual(h.trace,["api","set","library"]);
});

test("clearing status uses a separate label in every existing interface language", () => {
  const menu=readFileSync(new URL("./components/GameQuickMenu.tsx",import.meta.url),"utf8");
  assert.ok(/value=\{progress\} options=\{\[\{ id: "", label: t\("No status"\) \}/.test(menu),"status-specific empty label absent");
  const builtin=readFileSync(new URL("./locales/game-customization.ts",import.meta.url),"utf8");
  const row=JSON.parse(builtin.match(/\["No status",[^\n]+?\]/)?.[0] ?? "[]");
  assert.deepEqual(row,["No status","Nessuno stato","Aucun statut","Kein Status","Sin estado","Без статуса"]);
  const dir=new URL("./locales/translations/",import.meta.url);
  const files=readdirSync(dir).filter(name=>name.endsWith(".json"));
  assert.equal(files.length,22);
  for(const name of files){ const table=JSON.parse(readFileSync(new URL(name,dir),"utf8")); assert.equal(typeof table["No status"],"string",name); assert.ok(table["No status"].trim().length>0,name); }
});
