// Aster, c 2026 LoZazaMastro. GPL-3.0-or-later with the terms in NOTICE.md: keep this line.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
const file=readFileSync(new URL("./store.ts",import.meta.url),"utf8");
const start=file.indexOf("export async function startInstall(");
const end=file.indexOf("\nconst storeUpdateQueue",start);
assert.ok(start>=0&&end>start);
const source=stripTypeScriptTypes(file.slice(start,end).replace("export async function","async function"))+"\nstartInstall";
function fixture(provider){
  const game={id:provider+":42",name:"Test game",source:provider,installed:false,managedInstall:true};
  const state={installs:{},settings:{aster:{}},accounts:{steam:{connected:false}}};
  const checks=[],calls=[];
  const installStarts=new Map();
  const dropInstall=id=>{delete state.installs[id];installStarts.delete(id);};
  const startInstall=runInNewContext(source,{isCatalog:()=>false,externalInstall:()=>false,get:()=>state,set:f=>Object.assign(state,typeof f==="function"?f(state):f),installStarts,pendingInstallAccess:new Map(),rememberInstalls(){},checkAccess:()=>{const p=Promise.withResolvers();checks.push(p);return p.promise;},dropInstall,rememberActivityOrigin(){},api:{installGame:async(id,chosen,options)=>{calls.push([id,chosen,options.location]);}},launcherInstallFeedback(){},toast(){},errorText:String});
  return {game,state,checks,calls,startInstall,dropInstall};
}
for(const provider of ["epic","gog","xbox","steam","ubisoft"]){
  test(provider+": stale authorization cannot start canceled request or install the wrong DLC",async()=>{
    const f=fixture(provider), id=f.game.id;
    const first=f.startInstall(f.game,false,["old-addon"],{location:"old"});
    f.dropInstall(id); const second=f.startInstall(f.game,false,["new-addon"],{location:"new"});
    f.checks[0].resolve(true); await first; assert.deepEqual(f.calls,[]);
    f.checks[1].resolve(true); await second; assert.deepEqual(f.calls,[[id,["new-addon"],"new"]]);
  });
  test(provider+": stale rejection must not remove the replacement request",async()=>{
    const f=fixture(provider),id=f.game.id;
    const first=f.startInstall(f.game,false,undefined,{location:"old"});
    f.dropInstall(id); const second=f.startInstall(f.game,false,undefined,{location:"new"}); const current=f.state.installs[id];
    f.checks[0].resolve(false); await first; assert.equal(f.state.installs[id],current);
    f.checks[1].resolve(true); await second; assert.deepEqual(f.calls,[[id,undefined,"new"]]);
  });
}

test("canceling a single Epic request before access returns does not start a download",async()=>{
  const f=fixture("epic"),id=f.game.id;const job=f.startInstall(f.game,false,undefined,{location:"old"});
  f.state.installs[id]={...f.state.installs[id],state:"canceling"};f.checks[0].resolve(true);await job;
  assert.deepEqual(f.calls,[]);assert.equal(f.state.installs[id],undefined);
});
test("prior GOG authorization cannot remove a newer request that is also canceling",async()=>{
  const f=fixture("gog"),id=f.game.id;const first=f.startInstall(f.game);
  f.dropInstall(id);const second=f.startInstall(f.game);f.state.installs[id]={...f.state.installs[id],state:"canceling"};const newer=f.state.installs[id];
  f.checks[0].resolve(false);await first;assert.equal(f.state.installs[id],newer);
  f.checks[1].resolve(true);await second;assert.equal(f.state.installs[id],undefined);assert.deepEqual(f.calls,[]);
});
