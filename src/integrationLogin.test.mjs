import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");

test("explicit Discord sign-in starts at the official browser login URL", () => {
  const rust = read("../src-tauri/src/discord_account.rs");
  const login = rust.match(/const LOGIN_URL: &str = "([^"]+)";/)?.[1];
  assert.equal(login, "https://discord.com/login");
  const entry = rust.split("async fn discord_open_login(")[1]?.split("#[cfg(test)]")[0];
  assert.ok(entry);
  assert.match(entry, /Url::parse\(LOGIN_URL\)/);
  assert.doesNotMatch(entry, /(?:let page = WORKSPACE_URL|Url::parse\(WORKSPACE_URL\))/);
  assert.match(entry, /\.data_directory\(discord_profile\(&app\)\?\)/);
  assert.match(entry, /\.on_navigation\(discord_page\)/);
  assert.match(entry, /\.on_new_window\(\|_, _\| NewWindowResponse::Deny\)/);
});

test("Epic cancellation uses the translated shared message", () => {
  const rust = read("../src-tauri/src/epic_signin.rs");
  const message = rust.match(/get_webview_window\(WINDOW\)\.ok_or\("([^"]+)"\)/)?.[1];
  assert.equal(message, "Sign-in was closed before it finished");
  const pl = JSON.parse(read("./locales/translations/pl.json"));
  assert.equal(pl[message], "Logowanie zostało zamknięte przed zakończeniem");
});

test("Steam install keeps native-only default and requires opt-in before client fallback", () => {
  const ui = read("./components/StoreInstallDialog.tsx");
  const ipc = read("../src-tauri/src/lib.rs");
  const steam = read("../src-tauri/src/steam_install.rs");
  assert.match(ui, /\[directSteamOnly, setDirectSteamOnly\] = useState\(true\)/);
  assert.match(ui, /game\.source === "steam" && allowClient && !directSteamOnly \? \{ client: true \}/);
  assert.match(ipc, /let allow_client = options\.as_ref\(\)\.is_some_and\(\|choice\| choice\.client\);/);
  assert.match(steam, /else if !allow_client \{ Route::Blocked \}/);
  assert.match(steam, /install_route\(false, connection\(\), allow_client\)/);
  assert.match(steam, /if !allow_client \|\| route == Route::Blocked \{[\s\S]*?Code::SteamDirectDeclined[\s\S]*?hand_over\(&app/);
  const pl = JSON.parse(read("./locales/translations/pl.json"));
  assert.equal(pl["Installs without the Steam window are unavailable"], "Instalacje bez okna Steam są niedostępne");
});

test("Steam QR allows only official bounded authentication challenges", async () => {
  const { stripTypeScriptTypes } = await import("node:module");
  const source = read("./steamDownloads.ts").split("export function validSteamQr(")[1].split("/** Aster's Steam sign-in")[0];
  const check = Function("URL", stripTypeScriptTypes("function validSteamQr(" + source) + "\nreturn validSteamQr;")(URL);
  assert.equal(check("https://s.team/q/1/sample-123"), true);
  for (const bad of [null, "https://s.team.invalid/q/1/sample", "http://s.team/q/1/sample", "https://user@s.team/q/1/sample",
    "https://s.team/q/1/sample?other=true", "https://s.team/q/1/" + "a".repeat(513)]) assert.equal(check(bad), false);
});
test("Xbox QR validates the Microsoft link and user code, not the secret device token", async () => {
  const { stripTypeScriptTypes } = await import("node:module");
  const source = read("./components/XboxPhoneSignIn.tsx").split("export function validXboxQr(")[1].split("/** The Microsoft device code")[0];
  const check = Function("URL", stripTypeScriptTypes("function validXboxQr(" + source) + "\nreturn validXboxQr;")(URL);
  const challenge = {request:"test",url:"https://www.microsoft.com/link?otc=ABCD-1234",userCode:"ABCD-1234",expiresIn:300};
  assert.equal(check(challenge), true);
  for (const bad of [{url:"https://www.microsoft.com.invalid/link?otc=ABCD-1234"},{userCode:"OTHER"},
    {url:"https://www.microsoft.com/link?otc=ABCD-1234&otc=OTHER"},{expiresIn:0},{expiresIn:1000}]) assert.equal(check({...challenge,...bad}), false);
  const rust = read("../src-tauri/src/accounts.rs");
  const event = rust.split('app.emit_to("main", "xbox-device-code"')[1].split("})).map_err")[0];
  assert.match(event, /"userCode": user_code/);
  assert.doesNotMatch(event, /device_code|refresh_token|access_token/);
  assert.match(rust, /remaining.is_zero\(\).*Microsoft sign-in timed out/);
  assert.match(rust, /phone_canceled\(phone_request\)/);
});
test("GOG social authorization supports only controlled first-party popups and preserves callback state", () => {
  const rust = read("../src-tauri/src/external_stores.rs");
  assert.match(rust, /gog_social_navigation/);
  assert.match(rust, /NewWindowResponse::Create \{ window \}/);
  assert.match(rust, /gog_callback_code\(url.as_str\(\), expected_state\)/);
  assert.match(rust, /accounts.google.com[\s\S]*?Err\("Sign in in your browser"\)/);
  assert.match(rust, /get_webview_window\("gog-social-signin"\).*popup.close/);
});
