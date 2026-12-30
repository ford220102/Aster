import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import { achievementCountPercent, reportedAchievementCompletion, REPORTED_COMPLETION_WINDOW_MS, hideAchievementName } from "./achievementProgress.ts";

test("incomplete and inconsistent achievement counts never round to 100", () => {
  for (const [unlocked, total, expected] of [[0,100,0],[200,201,99],[999,1000,99],[201,201,100],[202,201,null],[0,0,null],[-1,5,null],[NaN,5,null],[1.5,5,null],[1,Infinity,null]]) {
    assert.equal(achievementCountPercent(unlocked,total),expected);
  }
  for(let total=1; total<1500; total++) assert.ok(achievementCountPercent(total-1,total)<100);
});
const rows=[{providerId:"first",unlocked:true},{providerId:"last",unlocked:true}];
const summary={unlocked:2,total:2,percent:100};
const now=1_000_000;
const complete=(list=rows, counts=summary, read=now, error=null, catalogOnly=false)=>
  reportedAchievementCompletion(list,counts,read,now,error,catalogOnly);
test("completion note requires current personal read and known nonzero matching counts", () => {
  assert.equal(complete(),true);
  assert.equal(complete([],summary),false);
  assert.equal(complete(rows,{total:0,unlocked:2,percent:100}),false);
  assert.equal(complete(rows,{...summary,total:3}),false);
  assert.equal(complete(rows,{...summary,unlocked:1}),false);
  assert.equal(complete(rows,summary,now,"offline"),false);
  assert.equal(complete(rows,summary,now,null,true),false);
  assert.equal(reportedAchievementCompletion(rows,summary,undefined,now,null,false),false);
});
test("cached or time-inconsistent snapshots never generate completion notice", () => {
  assert.equal(complete(rows,summary,now+1),false);
  assert.equal(complete(rows,summary,Infinity),false);
  assert.equal(complete(rows,summary,now-REPORTED_COMPLETION_WINDOW_MS),false);
  assert.equal(complete(rows,summary,now-REPORTED_COMPLETION_WINDOW_MS+1),true);
});
test("missing and duplicate identities or nonliteral unlock flags suppress completion", () => {
  for (const last of [{unlocked:true},{providerId:"",unlocked:true},{providerId:" ",unlocked:true},
    {providerId:"first",unlocked:true},{providerId:"last",unlocked:"true"},{providerId:"last",unlocked:false}]) {
    assert.equal(complete([rows[0],last]),false);
  }
});
test("actual unlocked secrets reveal their names, public catalogs cannot unlock secrets", () => {
  assert.equal(hideAchievementName({secret:true,unlocked:true},false),false);
  assert.equal(hideAchievementName({secret:true,unlocked:false},false),true);
  assert.equal(hideAchievementName({secret:true,unlocked:true},true),true);
  assert.equal(hideAchievementName({secret:false,unlocked:false},false),false);
});
const source=readFileSync(new URL("./gameInfo.ts",import.meta.url),"utf8");
const rememberSrc=stripTypeScriptTypes(source.slice(source.indexOf("export function rememberAchievements("),source.indexOf("const achievementsAsked")).replace(/^export /gm,""));
test("actual rememberAchievements repairs previously rounded 100 summary and respects provider rules", () => {
  const games=[{id:"steam:a",source:"steam",achievements:{unlocked:200,total:201,percent:100}},
    {id:"xbox:a",source:"xbox",achievements:{unlocked:200,total:201,percent:100}},
    {id:"steam:b",source:"steam",achievements:{unlocked:2,total:2,percent:100}}];
  const state={games};
  const recorded=[];
  const remember=runInNewContext(rememberSrc+"\nrememberAchievements",{
    achievementCountPercent, useStore:{setState(fn){Object.assign(state,fn(state))}},recordSteamAchievementRead:id=>recorded.push(id),
    emulatedAchievements:()=>false
  });
  const list=Array.from({length:201},(_,i)=>({unlocked:i<200}));
  remember("steam:a",list);
  assert.equal(state.games[0].achievements.percent,99);
  assert.equal(state.games[1].achievements.percent,100);
  assert.equal(state.games[2],games[2]);
  assert.deepEqual(recorded,["steam:a"]);
  remember("xbox:a",list);
  assert.equal(state.games[1].achievements.percent,100);
  remember("steam:b",[]);
  assert.equal(state.games[2],games[2]);
});
