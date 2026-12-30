import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

// Exercise the real useScrollFocus hook logic with a deterministic resize observer and
// layout geometry. This is not a native Windows display or physical controller test.
const hooks = readFileSync(new URL("./hooks.ts", import.meta.url), "utf8");
const code = stripTypeScriptTypes(hooks.slice(hooks.indexOf("const FOCUSABLE ="), hooks.indexOf("type ScrollAxis =")).replace(/^export /gm, ""));
function fixture(axis, pointer = false, enabled = true, retarget = false) {
  const calls = [], observers = [], cleanups = [];
  let display = 720, scroll = 720, stopped = 0;
  const document = { documentElement: { hasAttribute: () => pointer } };
  const focus = { get offsetWidth() { return display / 10; }, get offsetHeight() { return display / 10; },
    closest: () => null, getBoundingClientRect() { const start = display * 2 - scroll; return { top: start, left: start, height: display / 10, width: display / 10 }; } };
  const box = { ownerDocument: document, get clientWidth() { return display; }, get clientHeight() { return display; },
    get scrollWidth() { return display * 8; }, get scrollHeight() { return display * 8; },
    get scrollLeft() { return scroll; }, get scrollTop() { return scroll; },
    getBoundingClientRect() { return { left: 0, top: 0, width: display, height: display }; },
    querySelector: () => focus, querySelectorAll: () => [],
    scrollTo(args) { calls.push(args); scroll = args.top ?? args.left; } };
  const hook = runInNewContext(code + "\nuseScrollFocus", {
    document, useRef: current => ({ current }), useLayoutEffect: run => { const cleanup = run(); if (cleanup) cleanups.push(cleanup); },
    matchMedia: () => ({ matches: false }), getComputedStyle: () => ({ scrollSnapType: "mandatory" }),
    stopGlide: () => stopped++, stopGridScroll: () => stopped++, scrollGridTarget: () => scroll,
    scrollGridTo: (box, top, behavior) => box.scrollTo({top, behavior}),
    navigationScrollBehavior: reduced => reduced ? "instant" : "smooth",
    ResizeObserver: class { constructor(cb) { this.notify = cb; this.items = []; observers.push(this); } observe(item) { this.items.push(item); } disconnect() { this.closed = true; } },
  });
  hook({current: box}, 42, {axis, enabled, retarget});
  return { calls, observers, get stopped() {return stopped;}, get position() {return scroll;},
    isVisible: () => { const r = focus.getBoundingClientRect();return r.top >= 0 && r.top + r.height <= display; },
    resize(value) { display = value; for (const o of observers) if (!o.closed) o.notify(); },
    cleanup() { for (const fn of cleanups) fn(); } };
}
for (const options of [{axis:"y",retarget:false},{axis:"x",retarget:false},{axis:"y",retarget:true}]) {
  test(`fixed selection stays visible at 720p, 1080p, 1440p, 4K and back: ${options.axis}/${options.retarget}`, () => {
    const f = fixture(options.axis, false, true, options.retarget);
    assert.equal(f.isVisible(), true);
    for (const height of [1080,1440,2160,720]) {
      f.resize(height); assert.equal(f.isVisible(), true, `height ${height}`);
      assert.equal(f.calls.at(-1).behavior, "instant");
    }
    assert.equal(f.observers.length, 1);
    assert.equal(f.observers[0].items.length, 2);
    const n = f.calls.length; f.resize(720); assert.equal(f.calls.length, n, "duplicate observer delivery");
    f.cleanup(); f.resize(2160); assert.equal(f.calls.length,n,"observer disposed");
  });
}
test("pointer mode and inactive views never steal scrolling on resize", () => {
  for (const f of [fixture("y",true), fixture("x",false,false)]) {
    f.resize(2160); f.resize(720); assert.equal(f.calls.length,0);
  }
});
