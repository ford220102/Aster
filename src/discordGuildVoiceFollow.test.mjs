import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
const script = readFileSync(new URL("../src-tauri/src/discord_api.js", import.meta.url), "utf8");
const guild = "100000000000000001", channel = "200000000000000001", other = "200000000000000002";
const self = "300000000000000001", peer = "300000000000000002", third = "300000000000000003";
function runtime() {
  const events = [], users = new Map([[self,{id:self,username:"Self"}],[peer,{id:peer,username:"Peer"}]]);
  const room = { id: channel, guild_id: guild, type: 2, name: "Voice", parent_id: null };
  let followed = false, account = self, tick = 100_000, job = 0, rtcRoom = channel, rtcState = "RTC_CONNECTED", heard = [], states = [], failDispatch = false;
  const dispatch = event => {
    if (failDispatch) throw new Error("dispatcher not ready");
    events.push(JSON.parse(JSON.stringify(event)));
    if (event.type === "GUILD_SUBSCRIPTIONS" && event.guildId === guild) followed = true;
  };
  const store = (name, methods) => ({ getName: () => name, addChangeListener() {}, ...methods });
  const modules = [
    store("UserStore", { getCurrentUser: () => users.get(account), getUser: id => users.get(id), _dispatcher: {dispatch} }),
    store("ChannelStore", { getChannel: () => room, getMutableGuildChannelsForGuild: () => ({[channel]:room}) }),
    store("GuildStore", { getGuild: () => ({name:"Test"}) }),
    store("PermissionStore", { can: () => true }),
    store("SelectedChannelStore", { getVoiceChannelId: () => channel }),
    store("RTCConnectionStore", { getState: () => rtcState, getChannelId: () => rtcRoom, getUserIds: () => heard }),
    store("VoiceStateStore", { getVoiceStatesForChannel: () => followed ? states : [], _dispatcher: {dispatch} }),
    store("SpeakingStore", { isSpeaking: id => id === peer }),
  ];
  const window = { __asterRequire: { c: Object.fromEntries(modules.map((exports,i)=>[i,{exports}])) } };
  const context = vm.createContext({window,location:{origin:"https://discord.com"},Date:{now:()=>tick},setTimeout,clearTimeout});
  async function read(op="voice", selectedGuild=guild, expectOk=true) {
    const key = String(++job); context.args = {job:key,op,guild:selectedGuild};
    assert.equal(vm.runInContext(script + "(args)", context),"pending");
    for (let i=0;i<15 && !window.__asterJobs[key].done;i++) await new Promise(resolve=>setImmediate(resolve));
    const result = JSON.parse(JSON.stringify(window.__asterJobs[key].result));
    assert.equal(result.ok,expectOk); return result.data;
  }
  return {events,read,setStates(value){states=value},setHeard(value){heard=value},setRTC(room,state="RTC_CONNECTED"){rtcRoom=room;rtcState=state},advance(ms){tick+=ms},setAccount(id){account=id; followed=false},failDispatch(value){failDispatch=value},users};
}
const memberIds = rows => rows.map(x=>x.id);
const follows = r => r.events.filter(x=>x.type==="GUILD_SUBSCRIPTIONS");
test("viewing a server subscribes it and fills the actual channel roster",async()=>{
  const r=runtime();r.setStates([{userId:peer,channelId:channel}]);
  const data=await r.read("channels");
  assert.deepEqual(follows(r),[{type:"GUILD_SUBSCRIPTIONS",guildId:guild}]);
  assert.deepEqual(memberIds(data.channels[0].voiceUsers),[peer]);
});
test("active voice follows the guild, throttles, and follows again after idle interval",async()=>{
  const r=runtime();r.setStates([{userId:peer,channelId:channel}]);
  assert.deepEqual(memberIds((await r.read()).users),[peer]);
  await r.read("channels"); assert.equal(follows(r).length,1);
  r.advance(14999);await r.read();assert.equal(follows(r).length,1);
  r.advance(1);await r.read();assert.equal(follows(r).length,2);
});
test("failed dispatch is retryable, and a different signed-in account does not inherit throttle",async()=>{
  const r=runtime();r.failDispatch(true);await r.read();r.failDispatch(false);await r.read();assert.equal(follows(r).length,1);
  r.setAccount(peer);await r.read();assert.equal(follows(r).length,2);
});
test("audible members from this exact connected room fill missing roster; duplicates are removed",async()=>{
  const r=runtime();r.setStates([{userId:self,channelId:channel}]);r.setHeard([self,peer,peer,"bad"]);
  const data=await r.read();assert.deepEqual(memberIds(data.users),[self,peer]);assert.equal(data.users[1].speaking,true);
});
test("a connecting or mismatched RTC room never contributes participants",async()=>{
  const r=runtime();r.setStates([{userId:self,channelId:channel}]);r.setHeard([peer]);
  r.setRTC(other);assert.deepEqual(memberIds((await r.read()).users),[self]);
  r.setRTC(channel,"RTC_CONNECTING");assert.deepEqual(memberIds((await r.read()).users),[self]);
});
test("missing user names request only scoped unseen guild members and don't repeat",async()=>{
  const r=runtime();r.setStates([{userId:third,channelId:channel}]);r.setHeard([third]);
  assert.deepEqual(memberIds((await r.read()).users),[third]);
  await r.read();
  assert.deepEqual(r.events.filter(x=>x.type==="GUILD_MEMBERS_REQUEST"),[{type:"GUILD_MEMBERS_REQUEST",guildIds:[guild],userIds:[third],presences:false}]);
  r.users.set(third,{id:third,username:"Third"});assert.equal((await r.read()).users[0].name,"Third");
});
test("a malformed requested guild does not trigger a subscription",async()=>{
  const r=runtime();await r.read("channels","not-a-guild",false);assert.deepEqual(follows(r),[]);
});
