import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// Run the actual injected page job over synthetic client stores. No Discord account or network.
const script = readFileSync(new URL("../src-tauri/src/discord_api.js", import.meta.url), "utf8");
const guild = "100000000000000001", channel = "200000000000000001", other = "200000000000000002";
const self = "300000000000000001", peer = "300000000000000002", third = "300000000000000003";
const users = Object.fromEntries([[self, "Me"], [peer, "Peer"], [third, "Third"]].map(([id, username]) => [id, { id, username }]));
const state = (userId, channelId = channel, extra = {}) => ({ userId, channelId, ...extra });

async function readVoice(methods, op = "voice") {
  const store = (name, methods) => ({ getName: () => name, addChangeListener() {}, ...methods });
  const primary = { id: channel, guild_id: guild, type: 2, name: "Voice", parent_id: null };
  const secondary = { id: other, guild_id: guild, type: 2, name: "Other", parent_id: null };
  const modules = [
    store("UserStore", { getCurrentUser: () => users[self], getUser: id => users[id] }),
    store("ChannelStore", { getChannel: id => id === channel ? primary : secondary,
      getMutableGuildChannelsForGuild: () => ({ [channel]: primary, [other]: secondary }) }),
    store("GuildStore", { getGuild: () => ({ name: "Test" }) }),
    store("PermissionStore", { can: () => true }),
    store("SelectedChannelStore", { getVoiceChannelId: () => channel }),
    store("RTCConnectionStore", { getState: () => "RTC_CONNECTED", getChannelId: () => channel }),
    store("VoiceStateStore", methods),
    store("SpeakingStore", { isSpeaking: id => id === peer }),
  ];
  const window = { __asterRequire: { c: Object.fromEntries(modules.map((exports, i) => [i, { exports }])) } };
  const context = vm.createContext({ window, location: { origin: "https://discord.com" },
    args: { job: "test", op, guild }, setTimeout, clearTimeout });
  assert.equal(vm.runInContext(script + "(args)", context), "pending");
  for (let i = 0; i < 10 && !window.__asterJobs.test.done; i++) await new Promise(resolve => setImmediate(resolve));
  const result = JSON.parse(JSON.stringify(window.__asterJobs.test.result));
  assert.equal(result.ok, true);
  return op === "voice" ? result.data.users : result.data.channels;
}

const ids = rows => rows.map(row => row.id);
test("array-shaped channel data still reports members, mute and speaking state", async () => {
  const rows = await readVoice({ getVoiceStatesForChannel: id => id === channel ? [state(self), state(peer, channel, { selfMute: true })] : [] });
  assert.deepEqual(ids(rows), [self, peer]);
  assert.equal(rows[1].muted, true);
  assert.equal(rows[1].speaking, true);
});

test("channel-keyed roster preserves user ids even when records omit userId", async () => {
  const methods = { getVoiceStatesForChannel: id => id === channel ? { [self]: {}, [peer]: { self_deaf: true } } : {} };
  const rows = await readVoice(methods);
  assert.deepEqual(ids(rows), [self, peer]);
  assert.equal(rows[1].deafened, true);
  const channels = await readVoice(methods, "channels");
  assert.deepEqual(ids(channels[0].voiceUsers), [self, peer]);
  assert.equal(channels[1].voiceUsers, undefined);
});

test("Map records support user-id keys and a guild-scoped fallback", async () => {
  const rows = await readVoice({ getVoiceStatesForChannel: () => new Map(),
    getVoiceStates: () => new Map([[peer, {channel_id: channel}], [third, {channel_id: other}], [self, { channel_id: null }]]) });
  assert.deepEqual(ids(rows), [peer]);
});

test("invalid first result does not suppress valid guild fallback", async () => {
  const rows = await readVoice({ getVoiceStatesForChannel: () => [{ userId: "bogus" }],
    getVoiceStates: () => [state(peer)] });
  assert.deepEqual(ids(rows), [peer]);
});

test("disconnected or different-channel rows are never attributed to the requested channel", async () => {
  const rows = await readVoice({ getVoiceStatesForChannel: () => [state(self), state(peer, null), state(third, other), state(self)] });
  assert.deepEqual(ids(rows), [self]);
});

test("guild-level records without a channel are not attributed to the voice channel", async () => {
  const rows = await readVoice({ getVoiceStates: () => ({ [self]: {}, [peer]: { channelId: channel }, [third]: { channelId: other } }) });
  assert.deepEqual(ids(rows), [peer]);
});

test("an explicit user id conflicting with an id-keyed record is skipped", async () => {
  const rows = await readVoice({ getVoiceStatesForChannel: () => ({ [self]: { userId: peer }, [third]: {} }) });
  assert.deepEqual(ids(rows), [third]);
});

test("duplicate member records are de-duplicated", async () => {
  const rows = await readVoice({ getVoiceStatesForChannel: () => [state(peer), state(peer)] });
  assert.deepEqual(ids(rows), [peer]);
});

test("a missing or throwing store yields an empty roster", async () => {
  assert.deepEqual(await readVoice({}), []);
  assert.deepEqual(await readVoice({ getVoiceStatesForChannel() { throw new Error("unavailable"); } }), []);
});
