// Aster, © 2026 LoZazaMastro. GPL-3.0-or-later with the terms in NOTICE.md: keep this line.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";

const file = readFileSync(new URL("./storeInstall.ts", import.meta.url), "utf8");
const start = file.indexOf("export function publisherInstallNotice(");
const end = file.indexOf("\nexport function ", start + 1);
assert.ok(start >= 0 && end > start, "the notice must live in the real store installation route");
const notice = runInNewContext(stripTypeScriptTypes(file.slice(start, end).replace(/^export /, "")) + "\npublisherInstallNotice", { t: value => value });

const game = (source, extra = {}) => ({ source, installed: false, managedInstall: false, ...extra });

test("EA account import does not falsely promise a direct native game installation", () => {
  assert.equal(notice(game("ea"), false), "This game is installed and played through the EA app");
});

test("do not show the notice for installed, downloading, or managed games", () => {
  assert.equal(notice(game("ea", { installed: true }), false), undefined);
  assert.equal(notice(game("ea", { managedInstall: true }), false), undefined);
  assert.equal(notice(game("ea"), true), undefined);
});

test("Ubisoft's direct account choice, other stores, and games Aster manages remain unchanged", () => {
  assert.equal(notice(game("battlenet"), false), "This game is installed and played through another store's app");
  for (const source of ["ubisoft", "gog", "epic", "steam", "xbox", "amazon", "itch"]) {
    assert.equal(notice(game(source), false), undefined);
  }
  const details = readFileSync(new URL("./views/Details.tsx", import.meta.url), "utf8");
  assert.match(details, /publisherInstallNotice\(game, !!install\)/);
  assert.match(details, /\{publisherNote && <p className="details-note is-info">\{publisherNote\}<\/p>\}/);
});