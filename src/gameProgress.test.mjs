import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gameProgressStates, gameProgressFor, changeGameProgress, gameProgressCollections } from "./gameProgress.ts";
const game = (id, fields={}) => ({ id, kind:"game", installed:true, playtimeMinutes:55, favorite:true, ...fields });
test("explicit progress is independent from installation, favorite and playtime", () => {
  const games = [game("a",{installed:false,playtimeMinutes:0}),game("b"),game("c",{favorite:false,playtimeMinutes:200})];
  assert.deepEqual(gameProgressCollections(games,{}),[]);
  let stored = changeGameProgress({}, "a","completed");
  stored = changeGameProgress(stored,"b","playing");
  stored = changeGameProgress(stored,"c","backlog");
  assert.deepEqual(gameProgressCollections(games,stored).map(x=>[x.id,x.games.map(g=>g.id)]),
    [["progress:playing",["b"]],["progress:backlog",["c"]],["progress:completed",["a"]]]);
  assert.deepEqual(games,[game("a",{installed:false,playtimeMinutes:0}),game("b"),game("c",{favorite:false,playtimeMinutes:200})]);
});
test("setting, changing, and clearing one game never modifies another or a frozen saved map", () => {
  const saved = Object.freeze({"a":"playing","b":"paused","future":"future-state"});
  const changed=changeGameProgress(saved,"a","completed");
  assert.deepEqual(changed,{"a":"completed","b":"paused","future":"future-state"});
  assert.equal(saved.a,"playing");
  assert.deepEqual(changeGameProgress(changed,"a",""),{"b":"paused","future":"future-state"});
  assert.equal(gameProgressFor(changed,"future"),"");
  assert.equal(gameProgressFor(changed,"nothing"),"");
});
test("invalid or inherited status, prototype IDs and app/hidden/duplicate entries never become collections", () => {
  const inherited=Object.create({a:"playing"});
  assert.equal(gameProgressFor(inherited,"a"),"");
  assert.equal(gameProgressFor({"__proto__":"playing"},"__proto__"),"");
  assert.deepEqual(changeGameProgress({}, "__proto__", "playing"),{});
  assert.deepEqual(changeGameProgress({a:"playing"},"a","automatic"),{a:"playing"});
  const games=[game("hidden",{hidden:true}),game("app",{kind:"app"}),game("good"),game("good"),game("bad")];
  const saved={hidden:"paused",app:"playing",good:"paused",bad:"invalid"};
  const entries=gameProgressCollections(games,saved,"emulation:");
  assert.equal(entries.length,1);
  assert.equal(entries[0].id,"emulation:progress:paused");
  assert.deepEqual(entries[0].games.map(x=>x.id),["good"]);
});
test("all four explicit statuses are available for the controller dropdown, and none clears", () => {
  assert.deepEqual(gameProgressStates.map(x=>x[0]),["playing","paused","backlog","completed"]);
  const source = readFileSync(new URL("./components/GameQuickMenu.tsx",import.meta.url),"utf8");
  const field = readFileSync(new URL("./components/GameChoiceField.tsx",import.meta.url),"utf8");
  const library=readFileSync(new URL("./views/Library.tsx",import.meta.url),"utf8");
  assert.match(source,/item.id === "property-progress"\) return <GameChoiceField/);
  assert.match(source,/options=\{\[\{ id: "", label: t\("No status"\) \}/);
  assert.match(source,/!progressOpen/);
  assert.match(source,/commitSettings\(settings => \(\{/);
  assert.match(field,/action === "b".*onClose/);
  assert.match(field,/action === "a".*choose\(focus\)/);
  assert.match(field,/action === "up" \|\| action === "down"/);
  assert.match(library,/gameProgressCollections\(visible, progress\)/);
  assert.match(library,/gameProgressCollections\(emulated, progress, "emulation:"\)/);
});
