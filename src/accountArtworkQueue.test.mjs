import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const source = readFileSync(new URL("./store.ts", import.meta.url), "utf8");
const start = source.indexOf("let accountArtRunning = false;");
const end = source.indexOf("const get = useStore.getState;", start);
assert.ok(start >= 0 && end > start);
const queueCode = source.slice(start, end).replace("export function", "function");
function makeQueue(resolveArt, refreshLibrary) {
  return Function("api", "refreshLibrary", queueCode + "\nreturn refreshAccountArtwork;")({ resolveArt }, refreshLibrary);
}
const tick = () => new Promise(resolve => setImmediate(resolve));
test("account artwork retries the coalesced sync after an earlier lookup fails", async () => {
  let reject, calls = 0, refreshed = 0;
  const queue = makeQueue(() => { calls++; return calls === 1 ? new Promise((_, fail) => { reject = fail; }) : Promise.resolve(true); }, async () => { refreshed++; });
  queue(); queue(); queue();
  reject(new Error("temporary network failure"));
  await tick();
  assert.equal(calls, 2);
  assert.equal(refreshed, 1);
});
test("a failed lookup without a queued sync does not spin or prevent a later login", async () => {
  let calls = 0;
  const queue = makeQueue(async () => { calls++; throw new Error("offline"); }, async () => assert.fail("refresh after failed lookup"));
  queue(); await tick(); assert.equal(calls, 1);
  queue(); await tick(); assert.equal(calls, 2);
});
