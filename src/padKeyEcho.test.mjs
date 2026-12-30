import assert from "node:assert/strict";
import test from "node:test";
import { createPadEcho } from "./padKeyEcho.ts";

const PRESS = 1, TRIGGER = 2;

test("what Steam sends right after a press is dropped, a held button silences nothing", () => {
  const echo = createPadEcho();
  echo.setEnabled(true);
  assert.equal(echo.repeats(0), false);
  echo.sample(PRESS, 1000);
  assert.equal(echo.repeats(1040), true);
  assert.equal(echo.repeats(1200), false);
  // Sent in time, handed over late by a busy page; or sent just before the pad was read.
  assert.equal(echo.repeats(1300, 1030), true);
  assert.equal(echo.repeats(1300, 996), true);
});

test("a key that arrives before the pad's press counts once", () => {
  const echo = createPadEcho();
  echo.setEnabled(true);
  echo.key("a", 1000);
  assert.equal(echo.pressRepeats("b", 1020), false);
  assert.equal(echo.pressRepeats("a", 1020), true);
  assert.equal(echo.pressRepeats("a", 1030), false);
});

test("a trigger pulled slowly is a press all the way in, at whatever depth Steam clicks", () => {
  const echo = createPadEcho();
  echo.setEnabled(true);
  const pull = (at) => Math.round(Math.min(at / 2000, 1) * 32_767);
  for (let at = 0; at <= 2000; at += 8) {
    echo.sample(pull(at) > 4_096 ? TRIGGER : 0, at, [0, pull(at)]);
    if (pull(at) >= 512) assert.equal(echo.repeats(at + 8), true, `click at ${at} ms`);
  }
  // Held at the end, wavering a little, then let go: the mouse is the player's.
  for (let at = 2000; at <= 2400; at += 8) echo.sample(TRIGGER, at, [0, 32_767 - at % 256]);
  assert.equal(echo.repeats(2400), false);
  assert.equal(echo.turns(2400), true);
  for (let at = 2408; at <= 2600; at += 8) echo.sample(0, at, [0, Math.max(0, 32_767 - (at - 2400) * 200)]);
  assert.equal(echo.repeats(2600), false);
  assert.equal(echo.turns(2600), false);
  // The next pull counts again.
  echo.sample(0, 3000, [0, 3_072]);
  assert.equal(echo.repeats(3010), true);
});

test("without Steam, keyboard and wheel events are never filtered", () => {
  const echo = createPadEcho();
  echo.sample(PRESS, 1000, [0, 32000]);
  echo.key("a", 1000);
  assert.equal(echo.repeats(1020), false);
  assert.equal(echo.turns(1020), false);
  assert.equal(echo.pressRepeats("a", 1020), false);
});

test("manager stop or a pad disconnect clears pending echoes in both directions", () => {
  const echo = createPadEcho();
  echo.setEnabled(true);
  for (const disable of [() => echo.setEnabled(false), () => echo.reset()]) {
    echo.sample(PRESS, 1000, [0, 32000]);
    echo.key("a", 1000);
    disable();
    echo.setEnabled(true);
    assert.equal(echo.repeats(1020), false);
    assert.equal(echo.turns(1020), false);
    assert.equal(echo.pressRepeats("a", 1020), false);
  }
});

test("holding a face button does not swallow unrelated wheel turns", () => {
  const echo = createPadEcho();
  echo.setEnabled(true);
  echo.sample(PRESS, 1000, [0, 0]);
  assert.equal(echo.repeats(1020), true);
  assert.equal(echo.turns(1020), false);
  assert.equal(echo.turns(1600), false);
  echo.sample(PRESS, 2000, [0, 32000]);
  assert.equal(echo.turns(3000), true);
  echo.sample(PRESS, 3100, [0, 0]);
  assert.equal(echo.turns(3100), false);
});
