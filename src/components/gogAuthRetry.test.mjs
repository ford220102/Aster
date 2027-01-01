// Aster, c 2026 LoZazaMastro. GPL-3.0-or-later with the terms in NOTICE.md: keep this line.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
const file = readFileSync(new URL("./ExternalStoreLink.tsx", import.meta.url), "utf8");
const start = file.indexOf("  const run = async");
const end = file.indexOf("  const start = ()", start);
assert.ok(start >= 0 && end > start);
const source = stripTypeScriptTypes(file.slice(start,end)) + "\nrun";
function fixture(provider) {
  const state = {retry:undefined,error:"",checked:0,busy:""};
  const t = key => "translated:" + key;
  const run = runInNewContext(source, {provider,t,errorText: t,mounted:{current:true},running:{current:false},revision:{current:0},setBusy:v=>state.busy=v,setError:v=>state.error=v,setRetryAction:v=>state.retry=v,externalStoreStatus:async()=>{state.checked++;return {connected:false};},publish(){}});
  return {state,run};
}
test("GOG Google browser requirement selects the browser action without opening it", async()=>{
  const f=fixture("gog"); await f.run("signin",async()=>{throw "Sign in in your browser";});
  assert.equal(f.state.retry,"gog-browser"); assert.equal(f.state.error,"translated:Sign in in your browser"); assert.equal(f.state.busy,""); assert.equal(f.state.checked,1);
});
test("GOG expired browser callback focuses a fresh browser sign-in", async()=>{
  const f=fixture("gog"); await f.run("gog-browser",async()=>{throw "Request a new code";});
  assert.equal(f.state.retry,"gog-browser"); assert.equal(f.state.checked,1);
  await f.run("gog-browser",async()=>{}); assert.equal(f.state.retry,undefined); assert.equal(f.state.error,"");
});
test("other provider failure does not select GOG actions",async()=>{
  const f=fixture("epic"); await f.run("signin",async()=>{throw "Sign in in your browser";}); assert.equal(f.state.retry,undefined); assert.equal(f.state.checked,1);
});

test("return address uses browser retry path and refreshes library and artwork only after success", async()=>{
  const from=file.indexOf("  const completeGogBrowser = "); const to=file.indexOf("  const storefront = ",from); assert.ok(from>=0&&to>from);
  const events=[]; let pending;
  const callback=runInNewContext(stripTypeScriptTypes(file.slice(from,to))+"\ncompleteGogBrowser",{
    setGogReturn:v=>events.push(["prompt",v]),run:(id,op)=>{events.push(id);pending=op();},finishExternalStoreLink:async(provider,value)=>{events.push([provider,value]);return {connected:true};},publish:v=>events.push(v.connected),useStore:{setState:v=>events.push(v.games.length)},api:{getLibrary:async()=>[{}]},refreshAccountArtwork:()=>events.push("art")});
  callback(null); assert.deepEqual(events,[["prompt",false]]);
  callback("synthetic-return"); await pending; assert.deepEqual(events,[["prompt",false],["prompt",false],"gog-browser",["gog","synthetic-return"],true,1,"art"]);
  assert.match(file, /selectAction=\{retryAction\}/);
});
