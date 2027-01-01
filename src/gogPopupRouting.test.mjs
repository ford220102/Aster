import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const rust = readFileSync(new URL("../src-tauri/src/external_stores.rs", import.meta.url), "utf8");
test("trusted nested GOG social windows report a browser retry rather than silently dropping the click", () => {
  assert.ok(rust.includes("gog_nested_popup(&url, &nested_state, &nested_complete)"));
  assert.ok(rust.includes("gog_popup_unavailable(&popup_send)"));
});
test("unknown social destinations stay denied and callback state is still checked", () => {
  assert.ok(rust.includes("if !gog_social_navigation(url) { return false; }"));
  assert.ok(rust.includes("gog_callback_code(url.as_str(), expected_state)"));
});
