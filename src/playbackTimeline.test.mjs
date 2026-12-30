import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import { playbackTimeline, seekTarget, timelineJump, timelineSeek, timelineTime, sameLocalTrack } from "./playbackTimeline.ts";

test("unknown, invalid, and live playback never advertises a definite timeline", () => {
  for (const duration of [0, -1, NaN, Infinity]) assert.equal(playbackTimeline("track", duration, 1, true), null);
  for (const position of [undefined, -1, NaN, Infinity]) assert.equal(playbackTimeline("track", 200, position, true), null);
  assert.equal(playbackTimeline("", 100, 0, true), null);
});
test("local seeking stays inside real duration, rejects nonfinite values", () => {
  const timeline = playbackTimeline("local:x", 100, 95, true);
  assert.equal(timelineJump(timeline, 1), 100);
  assert.equal(timelineJump(playbackTimeline("local:x", 100, 4, true), -1), 0);
  assert.equal(timelineSeek(timeline, 25.5), 25.5);
  assert.equal(timelineSeek(timeline, NaN), null);
  assert.equal(seekTarget(100, Infinity), null);
  assert.equal(seekTarget(-1, 25), null);
});
test("remote reported playback is read-only and never seeks", () => {
  const timeline = playbackTimeline("provider:x", 100, 110, false);
  assert.equal(timeline.position, 100);
  assert.equal(timelineJump(timeline, -1), null);
  assert.equal(timelineSeek(timeline, 20), null);
  assert.equal(timelineSeek(null, 20), null);
});
test("formatted time has bounded minute/second fields and supports long tracks", () => {
  assert.equal(timelineTime(0), "0:00");
  assert.equal(timelineTime(61.9), "1:01");
  assert.equal(timelineTime(3661), "1:01:01");
  assert.equal(timelineTime(-1), "0:00");
  assert.equal(timelineTime(NaN), "0:00");
});
test("stale UI events cannot target another local track", () => {
  assert.equal(sameLocalTrack("local/a.flac", "local/b.flac"), false);
  assert.equal(sameLocalTrack(undefined, undefined), false);
  assert.equal(sameLocalTrack("", ""), false);
  assert.equal(sameLocalTrack("local/a.flac", "local/a.flac"), true);
});

// Run the actual source-level handler with a fake player; no accounts or audio
// playback. The same D-pad actions must preserve track/effect/lyrics navigation.
const stage = readFileSync(new URL("./components/NowPlayingStage.tsx", import.meta.url), "utf8");
const handler = stripTypeScriptTypes(stage.slice(stage.indexOf("  const handle = (action:"), stage.indexOf("  // Under the Control Center")));
function controls({ seekable = true, showLyrics = false, controlsShown = true } = {}) {
  const calls = [];
  const ctx = {
    title: "Test", options: { controls: true }, showControls: controlsShown && !showLyrics,
    lyricsControls: controlsShown && showLyrics, showLyrics, mediaVisible: !showLyrics,
    focused: 1, seekFocused: false, canSeek: seekable, transport: ["previous","play","next"],
    timeline: playbackTimeline("test", 100, 30, seekable),
    timelineJump, wakeHints() {}, wakeControls() {},
    setSeekFocused(value) { ctx.seekFocused = value; }, setFocused(value) { ctx.focused = value; },
    onSeek(seconds) { calls.push(["seek", seconds]); ctx.timeline.position = seconds; },
    onPrevious() { calls.push(["previous"]); }, onNext() { calls.push(["next"]); },
    onToggle() { calls.push(["toggle"]); }, onClose() { calls.push(["close"]); },
    moves: [() => calls.push(["previous"]), () => calls.push(["toggle"]), () => calls.push(["next"])],
    cycleEffect(n) { calls.push(["effect", n]); },
    lyricsScroll: { current: n => calls.push(["lyrics", n]) },
  };
  return { calls, ctx, handle: runInNewContext(handler + "\nhandle", ctx) };
}
test("D-pad selects seek row, jumps both ways and restores transport", () => {
  const { calls, ctx, handle } = controls();
  handle("up");
  assert.equal(ctx.seekFocused, true);
  handle("right");
  handle("left");
  assert.equal(handle("a"), "silent");
  handle("down");
  assert.equal(ctx.seekFocused, false);
  handle("right");
  handle("a");
  handle("lt");
  handle("rb");
  assert.deepEqual(calls, [["seek",40],["seek",30],["next"],["previous"],["effect",1]]);
});
test("remote and lyrics preserve old input rather than silently seek", () => {
  const remote = controls({ seekable: false });
  assert.equal(remote.handle("up"), "silent");
  remote.handle("left");
  remote.handle("a");
  assert.deepEqual(remote.calls, [["previous"]]);
  const lyrics = controls({ showLyrics: true });
  lyrics.handle("up");
  lyrics.handle("down");
  lyrics.handle("rt");
  assert.deepEqual(lyrics.calls, [["lyrics",-1],["lyrics",1],["next"]]);
});
test("hidden controls do not seek before the row can be shown", () => {
  const { ctx, calls, handle } = controls({ controlsShown: false });
  handle("up");
  assert.equal(ctx.seekFocused,true);
  handle("right");
  assert.equal(ctx.seekFocused,false);
  assert.deepEqual(calls, []);
});

// Actual seekMusic source is evaluated without loading an audio file.
const music=readFileSync(new URL("./music.ts", import.meta.url),"utf8");
const seekSource=stripTypeScriptTypes(music.slice(music.indexOf("export function seekMusic("),music.indexOf("export function jumpTrack(")).replace(/^export /gm,""));
test("seekMusic rejects bad values and handles disappearing metadata safely", () => {
  const audio={duration: 40,currentTime: 3};
  const states=[];
  const seek=runInNewContext(seekSource+"\nseekMusic",{audio,seekTarget,useMusic:{setState:v=>states.push(v.elapsed)}});
  assert.equal(seek(NaN),false);
  assert.equal(audio.currentTime,3);
  assert.equal(seek(99),true);
  assert.equal(audio.currentTime,40);
  assert.deepEqual(states,[40]);
  audio.duration=NaN;
  assert.equal(seek(2),false);
  audio.duration=20;
  Object.defineProperty(audio,"currentTime",{get:()=>3,set(){throw Error("source changed")}});
  assert.equal(seek(2),false);
  assert.deepEqual(states,[40]);
});
