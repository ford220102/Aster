// Aster, c 2026 LoZazaMastro. GPL-3.0-or-later with the terms in NOTICE.md: keep this line.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
const file=readFileSync(new URL("./MusicAccount.tsx",import.meta.url),"utf8");
const component=file.indexOf("function YouTubeAccount(");
const start=file.indexOf("  const confirm = async",component);
const end=file.indexOf("  const verifyAction:",start);
assert.ok(start>component&&end>start);
const source=stripTypeScriptTypes(file.slice(start,end))+"\n({confirm,startAutomatically,close})";
function fixture(){
  const events=[],status=Promise.withResolvers(),login=Promise.withResolvers();
  const api=runInNewContext(source,{autoStart:{current:true},starting:{current:false},closed:{current:false},interactive:{current:false},pending:false,forceSignIn:false,setBusy:v=>events.push(["busy",v]),setPhase:v=>events.push(["phase",v]),youtubeMusicStatus:()=>status.promise,youtubeMusicStart:()=>{events.push("start");return login.promise;},youtubeMusicVerify:()=>login.promise,youtubeMusicCancel:async()=>{events.push("cancel");},onClose:()=>events.push("close")});
  return {api,events,status,login};
}
test("closing YouTube Music while auto-check waits must not open a new sign-in window",async()=>{
  const f=fixture();const job=f.api.startAutomatically();f.api.close();f.status.resolve({phase:"idle"});await job;
  assert.equal(f.events.includes("start"),false);assert.equal(f.events.includes("cancel"),false);
});
test("closing an in-flight sign-in requests cancellation and discards late UI state",async()=>{
  const f=fixture();const job=f.api.confirm();f.api.close();f.login.resolve({phase:"waiting"});await job;
  assert.deepEqual(f.events,[ ["busy",true],"start","cancel","close" ]);
});
test("an open account still starts and publishes waiting phase normally",async()=>{
  const f=fixture();const job=f.api.confirm();f.login.resolve({phase:"waiting"});await job;
  assert.deepEqual(f.events,[["busy",true],"start",["phase","waiting"],["busy",false]]);
});
