// Aster, c 2026 LoZazaMastro. GPL-3.0-or-later with the terms in NOTICE.md: keep this line.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createMockExternalStores, mockStoreCanInstall, mockInstallSignInMessage, shouldPreviewStoreAccounts } from "./mockExternalStores.ts";
const games = [ {source:"ea",installed:true}, {source:"ea",installed:false}, {source:"ea",kind:"app",installed:true}, {source:"gog"}, {source:"epic"}, {source:"ubisoft"}, {source:"battlenet"}, {source:"amazon"} ];
test("account simulation runs only in an explicitly opted-in non-native development page",()=>{
  assert.equal(shouldPreviewStoreAccounts(true,false,"?mockStores=1"),true);
  for(const [dev,native,search] of [[false,false,"?mockStores=1"],[true,true,"?mockStores=1"],[true,false,""],[true,false,"?mockStores=0"]]) assert.equal(shouldPreviewStoreAccounts(dev,native,search),false);
  const api=readFileSync(new URL("./asterApi.ts",import.meta.url),"utf8");assert.match(api,/externalStorePreview = import\.meta\.env\.DEV && shouldPreviewStoreAccounts/);
});
test("each preview account can connect, synchronize and disconnect independently",async()=>{
  const accounts=createMockExternalStores(async()=>games);
  for(const provider of ["ea","gog","epic","ubisoft","battlenet","amazon"]){
    assert.deepEqual(await accounts.status(provider),{available:true,connected:false,games:0});
    await assert.rejects(accounts.sync(provider),/Not signed in/);
    const linked=await accounts.link(provider);assert.equal(linked.connected,true); assert.equal(linked.games,provider==="ea"?2:1);
    assert.deepEqual(await accounts.sync(provider),linked);
  }
  await accounts.disconnect("ea");assert.equal((await accounts.status("ea")).connected,false);assert.equal((await accounts.status("gog")).connected,true);
  assert.equal(await accounts.installedEa(),1);
  assert.equal((await createMockExternalStores(async()=>games).status("gog")).connected,false);
});
test("Ubisoft has separate direct-install demo session; unlinking it leaves library state",async()=>{
  const accounts=createMockExternalStores(async()=>games);assert.equal((await accounts.linkUbisoft()).installAccount,"Demo player");
  const library=await accounts.unlinkUbisoft();assert.equal(library.connected,true);assert.equal(library.installAccount,undefined);
  await accounts.disconnect("ubisoft");assert.equal((await accounts.status("ubisoft")).connected,false);
});
test("preview account card explicitly warns that no real accounts are connected",()=>{
  const card=readFileSync(new URL("./components/ExternalStoreLink.tsx",import.meta.url),"utf8");assert.match(card,/externalStorePreview \? t\("Preview only: test account, no real sign-in\."\)/);
  const pl=JSON.parse(readFileSync(new URL("./locales/translations/pl.json",import.meta.url),"utf8"));assert.match(pl["Preview only: test account, no real sign-in."],/bez prawdziwego logowania/);
});

test("Xbox preview skips native prerequisite notice but production still requires it", async()=>{
  const { stripTypeScriptTypes }=await import("node:module"); const { runInNewContext }=await import("node:vm");
  const source=readFileSync(new URL("./components/AccountFlow.tsx",import.meta.url),"utf8");const a=source.indexOf("  const run = async"),b=source.indexOf("  const label:",a);assert.ok(a>=0&&b>a);
  const code=stripTypeScriptTypes(source.slice(a,b))+"\nrun";
  for(const externalStorePreview of [false,true]){
    const events=[];const run=runInNewContext(code,{externalStorePreview,running:{current:false},copy:{disconnect:"xbox",service:"XBOX",signIn:async()=>{events.push("signin");return {xboxGamertag:"Demo"};}},xboxNote:false,setXboxNote:()=>events.push("note"),setBusy(){},setError(){},onChange:()=>events.push("changed"),toast(){},t:x=>x,rescan:()=>events.push("sync"),onClose:()=>events.push("close"),errorText:String});
    await run("signin");assert.deepEqual(events,externalStorePreview?["signin","changed","sync","close"]:["note"]);
  }
  assert.match(source,/!externalStorePreview && copy\.disconnect === "steam" && !connected/);
});

test("interactive account preview uses current login rather than an immutable query flag", async () => {
  const linked = new Set(); const accounts = createMockExternalStores(async()=>games, linked);
  const query = "?mockStores=1&mockSignedOut=steam,gog,epic";
  assert.equal(mockStoreCanInstall("steam",query,true,false,linked),false);
  assert.equal(mockStoreCanInstall("steam",query,true,true,linked),true);
  assert.equal(mockStoreCanInstall("steam",query,true,false,linked),false);
  for(const provider of ["gog","epic","amazon"]){
    assert.equal(mockStoreCanInstall(provider,query,true,false,linked),false);
    await accounts.link(provider);
    assert.equal(mockStoreCanInstall(provider,query,true,false,linked),true);
    await accounts.disconnect(provider);
    assert.equal(mockStoreCanInstall(provider,query,true,false,linked),false);
  }
  assert.equal(mockStoreCanInstall("gog","?mockSignedOut=gog",false,true,linked),false);
  assert.equal(mockStoreCanInstall("gog","",false,false,linked),true);
});

test("preview account-required message is readable in Polish",()=>{
  assert.match(mockInstallSignInMessage("steam","pl-PL",true),/Zaloguj się do Steam/);
  assert.match(mockInstallSignInMessage("gog","en",true),/Sign in to GOG/);
  assert.match(mockInstallSignInMessage("gog","pl",false),/Sign in to GOG/);
});
