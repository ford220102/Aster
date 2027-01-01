// Aster, © 2026 LoZazaMastro. GPL-3.0-or-later with the terms in NOTICE.md: keep this line.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

// Exercise the action list and copy from the actual store card, without a WebView or account.
const file = readFileSync(new URL("./ExternalStoreLink.tsx", import.meta.url), "utf8");
const start = file.indexOf("  const connected = ");
const end = file.indexOf("  return <>", start);
assert.ok(start >= 0 && end > start);
const script = stripTypeScriptTypes(file.slice(start, end)) + "\n;({ actions, intro, summary })";
const status = (extra = {}) => ({ available: true, connected: false, galaxyAvailable: false, galaxyLinked: false, games: 0, ...extra });

function card(provider, state, local = false) {
  const calls = [];
  const result = runInNewContext(script, {
    provider, status: state, installedLibrary: local, local, installed: 0, externalStorePreview: false,
    amazon: provider === "amazon", busy: "", store: { name: provider }, t: (s, args = {}) => s.replace(/\{(\w+)\}/g, (_, key) => args[key] ?? ""),
    sync() {}, disconnect() {}, storefront() {}, check() {}, gogBrowser() {}, start() { calls.push("link-library"); },
    run: async (_id, operation) => operation(), publish() {}, mounted: { current: true }, toast() {},
    linkUbisoftAccount: async () => { calls.push("direct-sign-in"); return state; },
    ubisoftSignOut: async () => { calls.push("direct-sign-out"); return state; },
    useStore: { setState() {} }, api: { getLibrary: async () => [] },
    refreshAccountArtwork() { calls.push("refresh-art"); },
    linkGogGalaxy: async () => {},
  });
  return { ...result, ids: Array.from(result.actions, action => action.id), calls };
}

test("Ubisoft offers direct Aster sign-in before the optional Connect library", async () => {
  const current = card("ubisoft", status());
  assert.deepEqual(current.ids, ["ubisoft-in", "signin"]);
  assert.match(current.intro, /^Sign in with your Ubisoft account/);
  await current.actions[0].run();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(current.calls, ["direct-sign-in", "refresh-art"]);
  current.actions[1].run();
  assert.deepEqual(current.calls, ["direct-sign-in", "refresh-art", "link-library"]);
});

test("an existing Connect library still offers direct sign-in first and preserves its controls", () => {
  const current = card("ubisoft", status({ connected: true, games: 2 }));
  assert.deepEqual(current.ids, ["ubisoft-in", "sync", "signout"]);
});

test("an already signed-in account does not focus sign-out and reports both states", () => {
  const current = card("ubisoft", status({ connected: true, games: 2, installAccount: "Player" }));
  assert.deepEqual(current.ids, ["sync", "signout", "ubisoft-out"]);
  assert.match(current.summary, /Connected/);
  assert.match(current.summary, /Signed in to Ubisoft as Player/);
});

test("when store availability is unknown or unavailable, preserve the browser and retry actions", () => {
  assert.deepEqual(card("ubisoft", undefined).ids, ["check", "browser"]);
  assert.deepEqual(card("ubisoft", status({ available: false })).ids, ["check", "browser"]);
  assert.deepEqual(card("ea", status()).ids, ["signin", "installed"]);
  assert.deepEqual(card("epic", status()).ids, ["signin"]);
});

const accountCard = readFileSync(new URL("./AccountCard.tsx", import.meta.url), "utf8");
const focusStart = accountCard.indexOf("  const found = actions.findIndex");
const focusEnd = accountCard.indexOf("  place.current = i;", focusStart);
assert.ok(focusStart >= 0 && focusEnd > focusStart);
const focusScript = stripTypeScriptTypes(accountCard.slice(focusStart, focusEnd)) + "\ni";
function selectedAction(actions, selected, previousIndex) {
  const next = runInNewContext(focusScript, { actions, selected, place: { current: previousIndex }, Math });
  return actions[next]?.id;
}

test("controller focus lands on Aster sign-in after the initial status arrives", () => {
  const loading = card("ubisoft", undefined);
  const ready = card("ubisoft", status());
  assert.equal(loading.ids[0], "check");
  assert.equal(selectedAction(ready.actions, loading.ids[0], 0), "ubisoft-in");
});

test("after direct sign-in succeeds, controller focus never moves onto sign-out", () => {
  for (const connected of [false, true]) {
    const signedIn = card("ubisoft", status({ connected, installAccount: "Player" }));
    assert.equal(selectedAction(signedIn.actions, "ubisoft-in", 0), connected ? "sync" : "signin");
    assert.match(signedIn.summary, /Signed in to Ubisoft as Player/);
  }
});

test("unavailable EA account keeps retry ahead of the external website", () => {
  const current=card("ea",status({available:false}));
  assert.equal(current.ids[0],"check");
  assert.ok(current.ids.includes("browser"));
  assert.ok(current.ids.includes("installed"));
});

test("GOG and Epic local libraries offer a connection retry without opening a website", () => {
  for (const provider of ["gog", "epic"]) assert.deepEqual(card(provider, status({available:false}), true).ids, ["sync", "check", "browser"]);
});
