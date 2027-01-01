// Aster, c 2026 LoZazaMastro. GPL-3.0-or-later with the terms in NOTICE.md: keep this line.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
const file=readFileSync(new URL("./discord.ts",import.meta.url),"utf8");
function section(first,last){const a=file.indexOf(first),b=file.indexOf(last,a);assert.ok(a>=0&&b>a);return stripTypeScriptTypes(file.slice(a,b).replace("export async function","async function"));}
const opener=section("export async function openDiscordWeb(","export async function openDiscordPage(");
const finish=section("export async function finishDiscordSignIn(","export type VoiceControl");
test("Discord browser sign-in uses official login instead of channels/app handoff",async()=>{
  const urls=[];const open=runInNewContext(opener+"\nopenDiscordWeb",{discordBridged:false,DISCORD_HOME:"https://discord.com/channels/@me",DISCORD_LOGIN:"https://discord.com/login",openDiscordPage:async(url)=>urls.push(url)});await open();assert.deepEqual(urls,["https://discord.com/login"]);
});
test("Discord completion cannot overwrite a more recent Steam or Xbox account state",async()=>{
  const state={accounts:{steam:{user:"current",connected:true,owned:4},xboxGamertag:"CurrentXbox",discordLinked:false},settings:{aster:{hiddenTabs:[]}}};
  const complete=runInNewContext(finish+"\nfinishDiscordSignIn",{useStore:{getState:()=>state,setState:v=>Object.assign(state,typeof v==="function"?v(state):v)},patchAster(){throw Error("unexpected");}});
  await complete({steam:{user:null,connected:false,owned:0},xboxGamertag:null,discordLinked:true});
  assert.equal(state.accounts.steam.user,"current");assert.equal(state.accounts.xboxGamertag,"CurrentXbox");assert.equal(state.accounts.discordLinked,true);
});
test("Discord completion initializes account status when none has been loaded",async()=>{
  const state={accounts:undefined,settings:{aster:{hiddenTabs:[]}}};const complete=runInNewContext(finish+"\nfinishDiscordSignIn",{useStore:{getState:()=>state,setState:v=>Object.assign(state,typeof v==="function"?v(state):v)},patchAster(){throw Error("unexpected");}});
  const incoming={steam:{user:null,connected:false,owned:0},xboxGamertag:null,discordLinked:true};await complete(incoming);assert.equal(state.accounts,incoming);
});
