import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = path => readFileSync(new URL(path, import.meta.url), "utf8");
const setup = source("../src-tauri/setup/Setup.cs");
const rust = source("../src-tauri/src/aster_update.rs");
const ui = source("./components/AsterUpdates.tsx");
const updateSetup = setup.slice(setup.indexOf("private static int ApplyUpdate("), setup.indexOf("// Keep only this attempt's renames."));
const native = rust.slice(rust.indexOf("pub fn run_setup("));

test("elevated setup accepts legacy update command without decoding caller path", () => {
  assert.match(setup, /args\[0\] == "--update"\) return ApplyUpdate\(\);/);
  assert.match(updateSetup, /private static int ApplyUpdate\(\)/);
  assert.doesNotMatch(updateSetup, /progressFile|File\.WriteAllText/);
});

test("updater cannot transmit a writable legacy progress path", () => {
  const match = rust.match(/const LEGACY_NO_PROGRESS_ARG: &str = "([^"]+)";/);
  assert.ok(match);
  assert.deepEqual([...Buffer.from(match[1], "base64")], [0]);
  assert.match(native, /format!\("--update \{LEGACY_NO_PROGRESS_ARG\}"\)/);
  assert.doesNotMatch(rust, /install-progress\.txt|read_to_string\(progress\)|encode\(progress/);
});

test("real installer result still determines update success and rollback", () => {
  assert.match(updateSetup, /Package\.Install\(/);
  assert.match(updateSetup, /files\.Finish\(result\)/);
  assert.match(updateSetup, /return \(int\)result/);
  assert.match(native, /WaitForSingleObject\(process\.as_raw_handle\(\), u32::MAX\)/);
  assert.match(native, /GetExitCodeProcess\(process\.as_raw_handle\(\), &mut code\)/);
  assert.match(native, /0 \| 3010 => Ok\(code\)/);
  assert.match(native, /1602 \| 1223 => Err\(super::DECLINED/);
  assert.match(rust, /report\(1\.0\)/);
});

test("download remains determinate; actual elevated install has no fabricated percent", () => {
  assert.match(ui, /total=\{installing && !installingFiles \? 100 : undefined\}/);
  assert.match(ui, /value=\{installing && !installingFiles \? Math\.round\(share \* 100\) : undefined\}/);
  assert.match(ui, /installingFiles \? t\("Installing"\) : <>\{t\("Downloading…"\)\} · \{Math\.round\(share \* 100\)\}%<\/>/);
});
