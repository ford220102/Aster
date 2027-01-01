// Aster, c 2026 LoZazaMastro. GPL-3.0-or-later with the terms in NOTICE.md: keep this line.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
const source = readFileSync(new URL("./useEaConnection.ts", import.meta.url), "utf8");
const script = stripTypeScriptTypes(source.replace(/^import .*$/gm, "").replace("export function", "function")) + "\nuseEaConnection";
const flush = () => new Promise(resolve => setImmediate(resolve));
function fixture(request) {
  const events = [], listeners = new Map(), doc = {hidden:false};
  let tick, cleanup;
  const window = {setInterval(fn) {tick=fn; return 1;}, clearInterval() {tick=undefined;}, addEventListener(name,fn){listeners.set(name,fn);}, removeEventListener(name){listeners.delete(name);}};
  doc.addEventListener=window.addEventListener; doc.removeEventListener=window.removeEventListener;
  const hook = runInNewContext(script,{useRef: current=>({current}),useEffect: fn=>{cleanup=fn();},window,document:doc,externalStoreStatus: request});
  hook(true,status=>events.push(status),()=>events.push("unavailable"));
  return {events,doc,listeners,tick:()=>tick?.(),close:()=>cleanup()};
}
test("EA initial IPC failure reports unavailable and a subsequent poll recovers", async()=>{
  let calls=0;
  const f=fixture(async()=>{if(++calls===1) throw Error("IPC unavailable"); return {connected:true};});
  await flush(); assert.deepEqual(f.events,["unavailable"]);
  await f.tick(); assert.deepEqual(f.events,["unavailable",{connected:true}]); f.close();
});
test("EA pending poll does not overlap and cleanup discards late failures", async()=>{
  let reject, calls=0;
  const f=fixture(()=>{calls++;return new Promise((_,r)=>{reject=r;});});
  await f.tick(); assert.equal(calls,1); f.close(); reject(Error("late")); await flush(); assert.deepEqual(f.events,[]); assert.equal(f.listeners.size,0);
});
test("EA hidden polling waits until visible", async()=>{
  let calls=0; const f=fixture(async()=>{calls++;return {connected:false};}); await flush();
  f.doc.hidden=true; await f.tick(); assert.equal(calls,1); f.doc.hidden=false; await f.listeners.get("visibilitychange")(); assert.equal(calls,2); f.close();
});
