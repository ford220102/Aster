import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
const source=readFileSync(new URL("./coverFit.ts",import.meta.url),"utf8");
const check=Function(stripTypeScriptTypes(source).replace(/^export /gm,"")+"\nreturn shouldCropPortrait")();
test("Flashback landscape and square art is not cropped to a portrait tile",()=>{
 for(const ratio of [undefined,460/215,184/69,1,0,Infinity,NaN]) assert.equal(check(false,2/3,ratio),false);
 assert.equal(check(false,2/3,600/900),true);
 assert.equal(check(true,2/3,600/900),false);
 assert.equal(check(false,1,600/900),false);
});
test("All regular PC covers use fitted renderer and demos have a visible marker",()=>{
 const component=readFileSync(new URL("./components/Cover.tsx",import.meta.url),"utf8");
 assert.match(component,/\{\(emulation \|\| !search\)\s*\? <FittedCoverArt/);
 assert.match(component,/cover-fallback-name/);
 assert.match(component,/t\("Demo"\)/);
});
