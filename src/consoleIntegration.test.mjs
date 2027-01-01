// Aster, c 2026 LoZazaMastro. GPL-3.0-or-later with the terms in NOTICE.md: keep this line.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
const read = file => readFileSync(new URL(file, import.meta.url), "utf8");
const store = read("./store.ts");
const native = read("../src-tauri/src/lib.rs");
test("account-only games participate in automatic artwork lookup, with bounded parallelism", () => {
  const resolver = native.slice(native.indexOf("async fn resolve_art("), native.indexOf("if todo.is_empty()", native.indexOf("async fn resolve_art(")));
  assert.match(resolver, /external_stores::merge\(&mut games, &cache.owned_external, &user.accounts, &user.settings.sources\)/);
  assert.match(resolver, /games\s*\.iter\(\)/);
  assert.match(read("../src-tauri/src/art.rs"), /buffer_unordered\(3\)/);
});
test("external store install without explicit consent never calls the native installer", async () => {
  const body = store.slice(store.indexOf("export async function startInstall("), store.indexOf("const storeUpdateQueue")).replace("export ", "");
  for (const source of ["ea", "battlenet", "gog", "ubisoft", "itch"]) {
    const state = { installs: {}, settings: { aster: { allowExternalInstallClient: false } } };
    let calls = 0;
    const start = runInNewContext(stripTypeScriptTypes(body)+"\nstartInstall", {
      get: () => state, set: value => Object.assign(state, typeof value === "function" ? value(state) : value),
      isCatalog: () => false, externalInstall: () => true,
      installStarts: new Map(), pendingInstallAccess: new Map(), rememberInstalls() {}, checkAccess: async () => true,
      api: { installGame: async () => { calls++; } }
    });
    const game = { id: source+":1", source, installed:false };
    await start(game, true);
    assert.equal(state.clientInstallAsk, game.id);
    assert.equal(calls, 0);
    await start(game, true, undefined, {client:true});
    assert.equal(calls, 0);
    state.settings.aster.allowExternalInstallClient = true;
    await start(game, true, undefined, {client:true});
    assert.equal(calls, 1);
  }
  assert.match(native, /external_installs::supports\(&game.source\) && !through_client/);
});
test("failed direct downloads cannot open an external client without confirmation", () => {
  const route=store.slice(store.indexOf("// Never open a different store window"), store.indexOf('if (p.state === "error") return toast',store.indexOf("// Never open a different store window")));
  assert.match(route,/clientInstallAsk: game.id/);
  assert.doesNotMatch(route,/api.installGame|installThroughClient/);
});
test("GOG cancel opens a top-layer dialog with the safe action focused", () => {
  const prompt = read("./components/CancelPrompt.tsx");
  assert.match(prompt, /useSurfaceDialog\(dialog/);
  assert.match(prompt, /initialAction="keep"/);
  assert.match(prompt, /active=\{!suspended\} immediate/);
  assert.match(prompt, /if \(discard && game && install\) cancelInstall/);
});
test("Battle.net must have a real client before starting a tracked install", () => {
  const external = read("../src-tauri/src/external_installs.rs");
  assert.match(external, /bounded_wait \|\| game.source == "battlenet"/);
  assert.match(external, /if require_client \{ return Err\(CLIENT_MISSING.into\(\)\); \}\s*"https:\/\/download.battle.net\/"/);
});

test("GOG browser login is optional, uses the existing checked OAuth callback and masks the return address", () => {
  const panel = read("./components/ExternalStoreLink.tsx");
  assert.match(panel, /beginExternalStoreLink\("gog"\)/);
  assert.match(panel, /finishExternalStoreLink\("gog", value\)/);
  assert.match(panel, /masked maxLength=\{8192\}/);
  const auth = read("../src-tauri/src/external_stores.rs");
  assert.match(auth, /gog_callback_code\(&code, &expected_state\)/);
});
test("Discord controller sign-in directly opens the official login, with bounded native wait", () => {
  const ui = read("./discord.ts").split("export function openDiscordLogin()")[1].split("export async function openDiscordWeb()")[0];
  assert.match(ui, /openDiscordTab\(\)/);
  assert.match(ui, /openDiscordWeb\(\)/);
  const rust = read("../src-tauri/src/discord_account.rs").split("async fn discord_open_login(")[1].split("#[cfg(test)]")[0];
  assert.match(rust, /window.show\(\)/);
  assert.match(rust, /window.set_focus\(\)/);
  assert.match(rust, /timeout\(Duration::from_secs\(600\)/);
});

test("Game Pass partner handoffs require an explicit choice without breaking native Game Pass packages", () => {
  const branch=store.slice(store.indexOf("// Game Pass partner titles may open"),store.indexOf("// Its page says whether"));
  assert.match(branch,/isCatalog\(game\) && game.tags\?\.includes\("external"\)/);
  assert.match(branch,/clientInstallAsk: game.id/);
  const approve=store.slice(store.indexOf("export function installThroughClient("),store.indexOf("const epicClientFallback"));
  assert.match(approve,/api.launchGame\(game.id\)/);
});

test("account games without a native portrait are eligible for a verified catalog cover, not a random image", () => {
  const covers = read("../src-tauri/src/cover_cache.rs");
  assert.match(covers,/\(local_game\(&game\) \|\| store_game\(&game\)\) && game.art.cover.is_empty\(\)/);
  assert.match(covers,/batch_urls\(http, state, "igdb", "vertical", game.catalog_title\(\)\)/);
  assert.match(covers,/fetch_image\(http, &urls, trusted_portrait, format, true\)/);
});

// Regression for the live Watch_Dogs and Battlefield 6 blank Game Pass tiles.
test("portrait covers try the game's square artwork and hero before giving up", () => {
  const component = read("./components/Cover.tsx");
  const source = component.slice(component.indexOf("function pcCoverSources("), component.indexOf("/** The first picture of a game's tile"));
  const fn = Function("isUninstalledGog", "gogPortraitSources", stripTypeScriptTypes(source)+"\nreturn pcCoverSources;")(() => false, () => []);
  assert.deepEqual(fn({source:"xbox",art:{cover:["poster"],squareCover:["square"],hero:["hero","poster"]}}, false), ["poster","square","hero"]);
  assert.deepEqual(fn({source:"ea",art:{cover:[],squareCover:[],hero:["hero"]}}, false), ["hero"]);
});
test("Microsoft Store image CDN uses disk-backed thumbnails and rejects lookalike domains", () => {
  const source = read("./artLoader.ts");
  const fn = Function("URL", stripTypeScriptTypes(source.slice(source.indexOf("const SIZED_HOSTS"), source.indexOf("/** A picture `thumbSrc`"))).replace("export function","function")+"\nreturn isRemoteArt;")(URL);
  assert.equal(fn("https://store-images.s-microsoft.com/image/a?w=600"),true);
  assert.equal(fn("https://cdn.microsoft.com/image/a"),false);
  assert.equal(fn("https://other.store-images.s-microsoft.com/image/a"),false);
});
test("a stalled cover keeps a readable title and uses bounded retries without stale attempt updates", () => {
  const img = read("./components/Img.tsx");
  assert.match(img,/coverImage && !loaded && fallback/);
  assert.match(img,/setTimeout\(fail, isThumbSrc\(src\) \? 25000 : 10000\)/);
  assert.match(img,/a.index === cur.index && a.original === cur.original/);
  assert.match(img,/clearTimeout\(timer\)/);
  const details = read("./views/Details.tsx");
  assert.match(details,/\.\.\.game.art.logo, \.\.\.\(info\?\.logo \?\? \[\]\)/);
  assert.match(details,/openInstallClient\(game.id\).*\}, cancel\]/);
});

test("publisher artwork is refreshed once and stale failed covers retry through title-matched catalog", () => {
  const art = read("../src-tauri/src/art.rs");
  assert.match(art,/steam_store_picture_art\(&http, appid\)\.await/);
  assert.match(read("../src-tauri/src/lib.rs"),/!r.publisher_art_checked/);
  assert.match(read("../src-tauri/src/lib.rs"),/covers.retry_failed_portrait\(\)/);
  assert.match(read("../src-tauri/src/cover_cache.rs"),/!result.as_ref\(\).is_ok_and\(Option::is_some\)/);
});

test("console-only install is the default in UI and all native publisher handoff entry points", () => {
  assert.equal(JSON.parse(read("./firstRun.json")).allowExternalInstallClient, false);
  assert.match(read("./components/ClientInstallPrompt.tsx"), /if \(allowed\) installThroughClient\(id\)/);
  assert.match(read("./components/StoreInstallDialog.tsx"), /allowClient && !directSteamOnly/);
  assert.match(native, /choice.client\) && !external_installs::publisher_installer_allowed/);
  assert.match(native, /game_pass_target\(&listing\).*\n\s*if !external_installs::publisher_installer_allowed/);
  assert.match(read("../src-tauri/src/external_installs.rs"), /if !publisher_installer_allowed\(&state\)/);
});
