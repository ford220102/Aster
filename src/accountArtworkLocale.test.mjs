import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
const root = new URL("./locales/", import.meta.url);
const required = ["Artwork temporarily unavailable","Download interrupted","Epic sign-in expired","Invalid GOG sign-in state. Request a new code."];
const tokens = s => (s.match(/\{[a-zA-Z0-9_]+\}/g) ?? []).sort();
const jsonFiles = readdirSync(new URL("translations/",root)).filter(name=>name.endsWith(".json"));
for (const name of jsonFiles) test(name+": artwork and sign-in errors stay localized and placeholders remain intact",()=>{
 const catalog=JSON.parse(readFileSync(new URL("translations/"+name,root),"utf8"));
 for (const k of required) assert.ok(typeof catalog[k]==="string" && catalog[k].trim() && catalog[k]!==k,k);
 for (const [k,v] of Object.entries(catalog)) if(typeof v==="string") assert.deepEqual(tokens(v),tokens(k),k);
});
for(const lang of ["de","es","fr","it","ru"]) test(lang+": built-in artwork and sign-in errors are localized",()=>{
 const text=readFileSync(new URL(lang+".ts",root),"utf8");
 for(const k of required) {
  const entry=text.split("\n").find(line=>line.trimStart().startsWith(JSON.stringify(k)+":"));
  assert.ok(entry,k); const value=JSON.parse(entry.slice(entry.indexOf(":" )+1).trim().replace(/,$/,""));
  assert.ok(value.trim() && value!==k,k); assert.deepEqual(tokens(value),tokens(k));
 }
});
