import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const native = read("../src-tauri/src/opensense.rs");
const client = read("./opensense.ts");
const widget = read("./components/OpenSenseWidget.tsx");

test("unsupported systems and ordinary web preview expose no simulated hardware", () => {
  assert.match(native, /if !compatible_laptop\(\) \{ return Ok\(Status::default\(\)\); \}/);
  assert.match(native, /if !compatible_laptop\(\) \{ return Err\(NOT_OFFERED.into\(\)\); \}/);
  assert.match(client, /new URLSearchParams\(location.search\).has\("opensensePreview"\) \? sample\(\)/);
  assert.match(client, /if \(!status\?\.installed \|\| !status.ready \|\| !status.controls\) return;/);
  assert.match(client, /if \(!now\?\.installed \|\| !now.ready \|\| !own\) return \[\];/);
});

test("fan cleaning and battery calibration are explicitly armed before sending a change", () => {
  assert.match(client, /confirm: t\("The fans run backwards for a moment. Press again to start."\)/);
  assert.match(client, /toggle\("power", "calibration", "Battery calibration",\s+t\("The battery charges, empties and charges again./);
  assert.match(widget, /if \(confirm && armed !== control.id\) return setArmed\(control.id\);/);
  assert.ok(widget.includes('setArmed("")'));
});

const localizedKeys = source => source.split(/\r?\n/)
  .filter(line => line.startsWith('  ["') && line.endsWith("],"))
  .map(line => JSON.parse(line.trim().slice(0, -1))[0]);

test("OpenSense catalog extraction is identical for POSIX LF and Windows CRLF checkouts", () => {
  const lf = read("./locales/opensense.ts").replace(/\r?\n/g, "\n");
  const crlf = lf.replace(/\n/g, "\r\n");
  const keys = localizedKeys(lf);
  assert.equal(keys.length, 54);
  assert.equal(new Set(keys).size, 54);
  assert.deepEqual(localizedKeys(crlf), keys);
});

test("new OpenSense strings exist in all existing localized catalogs", () => {
  const keys = localizedKeys(read("./locales/opensense.ts"));
  assert.equal(keys.length, 54);
  assert.equal(new Set(keys).size, 54);
  const files = readdirSync(new URL("./locales/translations/", import.meta.url)).filter(file => file.endsWith(".json"));
  assert.equal(files.length, 22);
  for (const file of files) {
    const locale = JSON.parse(read("./locales/translations/" + file));
    for (const key of keys) {
      assert.equal(typeof locale[key], "string", file + ": " + key);
      assert.ok(locale[key].trim(), file + ": " + key);
      assert.deepEqual(locale[key].match(/\{[^}]+\}/g) ?? [], key.match(/\{[^}]+\}/g) ?? [], file + ": " + key);
    }
  }
});
