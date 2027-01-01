import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
const read = p => readFileSync(new URL(p,import.meta.url),"utf8");
test("fixed settings icons are available without downloading the full catalogue",()=>{
 const component=read("components/SettingsShortcutIcon.tsx");
 assert.doesNotMatch(component,/useShortcutIcons\(/);
 const full=JSON.parse(read("assets/shortcuts/icon-catalog.json"));
 const compact=read("assets/shortcuts/settings-icon-catalog.json");
 const subset=JSON.parse(compact);
 const keys=new Set([...component.matchAll(/^  "[\w:-]+": "([\w-]+)",?\r?$/gm)].map(x=>x[1]).concat(["adjustments","bell"]).map(x=>x+"-outline"));
 assert.ok(keys.size>100);
 assert.deepEqual(Object.keys(subset).sort(),[...keys].sort());
 for(const key of keys) assert.deepEqual(subset[key],full[key],key);
 assert.ok(Buffer.byteLength(compact)<Buffer.byteLength(read("assets/shortcuts/icon-catalog.json"))/5);
});
