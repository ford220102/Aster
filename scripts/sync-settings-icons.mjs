// Aster, GPL-3.0-or-later; derived from the bundled Tabler catalogue (see NOTICE.txt).
import { readFileSync, writeFileSync } from "node:fs";
const root = new URL("../", import.meta.url);
const source = readFileSync(new URL("src/components/SettingsShortcutIcon.tsx",root),"utf8");
const all = JSON.parse(readFileSync(new URL("src/assets/shortcuts/icon-catalog.json",root),"utf8"));
const ids = [...new Set([...source.matchAll(/^  "[\w:-]+": "([\w-]+)",?\r?$/gm)].map(m=>m[1]).concat(["adjustments","bell"]).map(name=>name+"-outline"))].sort();
const lines = ids.map(id=>{
 if (!all[id]) throw new Error("Missing settings icon: "+id);
 return "  "+JSON.stringify(id)+": "+JSON.stringify(all[id]);
});
const result="{\n"+lines.join(",\n")+"\n}\n";
writeFileSync(new URL("src/assets/shortcuts/settings-icon-catalog.json",root),result);
console.log(ids.length+" fixed icons; "+Buffer.byteLength(result)+" bytes vs "+Buffer.byteLength(JSON.stringify(all))+" bytes full catalogue");
