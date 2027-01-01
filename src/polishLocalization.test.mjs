// Aster, © 2026 LoZazaMastro. GPL-3.0-or-later with the terms in NOTICE.md: keep this line.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../src-tauri/src", import.meta.url));
const pl = JSON.parse(readFileSync(new URL("./locales/translations/pl.json", import.meta.url), "utf8"));

test("Polish catalogue preserves all variables in literal translations", () => {
  const tokens = value => (value.match(/\{[a-zA-Z0-9_]+\}/g) ?? []).sort();
  for (const [key, val] of Object.entries(pl)) {
    if (typeof val === "string") assert.deepEqual(tokens(val), tokens(key), key);
  }
});
test("Polish catalogue covers fixed user-facing native Err and ok_or messages", () => {
  const missing = new Set();
  for (const path of readdirSync(root, {recursive:true}).filter(x => x.endsWith(".rs"))) {
    const source = readFileSync(join(root, path), "utf8");
    for (const match of source.matchAll(/(?:Err\(|ok_or\()\s*"([^"\r\n]{4,150})"/g)) {
      const key = match[1];
      if (!key.includes("://") && key.includes(" ") && /^[A-Z]/.test(key) && !Object.hasOwn(pl, key)) missing.add(key);
    }
  }
  assert.deepEqual([...missing].sort(), []);
});
test("known Polish native error prefixes are translated without losing diagnostics", () => {
  const source = readFileSync(new URL("./i18n.ts", import.meta.url), "utf8");
  const code = source.slice(source.indexOf("const NO_DESKTOP_BRIDGE"), source.indexOf("/**\n * The interface string", source.indexOf("const NO_DESKTOP_BRIDGE"))).replace("export const", "const");
  const fn = Function("catalog","catalogText","t",stripTypeScriptTypes(code)+"\nreturn errorText;")(pl, key=>pl[key], key=>pl[key]??key);
  assert.equal(fn("Couldn't reach Microsoft: HTTP 503"), "Nie udało się połączyć z Microsoft: HTTP 503");
  assert.equal(fn("Invalid GOG sign-in state. Request a new code."), "Nieprawidłowy stan logowania GOG. Poproś o nowy kod.");
  assert.equal(fn("unknown technical detail"), "unknown technical detail");
});
