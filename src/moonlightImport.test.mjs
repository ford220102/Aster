import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { safeMoonlightPreview, toggleMoonlightSelection, moonlightSelectedRows, MOONLIGHT_SELECTION_LIMIT } from "./moonlightImport.ts";

test("preview strips host-provided commands, art, and extra fields", () => {
  const result=safeMoonlightPreview([{id:1,name:'Game, "Edition"',cmd:"untrusted",boxart:"https://example.invalid"}]);
  assert.deepEqual(result,[{id:1,name:'Game, "Edition"'}]);
});
test("duplicate/injected/invalid preview entries reject the entire list", () => {
  for (const list of [[{id:1,name:"Game"},{id:1,name:"Other"}],
    [{id:1,name:"Game"},{id:2,name:"game"}],[{id:1,name:"--quit"}],[{id:0,name:"Game"}],
    [{id:1,name:"Game\nInjected"}],[{id:1,name:"  Game"}],[{id:"1",name:"Game"}]]) {
    assert.equal(safeMoonlightPreview(list),null);
  }
  assert.deepEqual(safeMoonlightPreview([]),[]);
});
test("only explicit selection is submitted, capped and without mutating earlier set", () => {
  const original=new Set([1]);
  const next=toggleMoonlightSelection(original,2);
  assert.deepEqual([...original],[1]);
  assert.deepEqual([...next],[1,2]);
  assert.deepEqual([...toggleMoonlightSelection(next,1)],[2]);
  const capped=new Set(Array.from({length:MOONLIGHT_SELECTION_LIMIT},(_,i)=>i+1));
  assert.equal(toggleMoonlightSelection(capped,999).size,MOONLIGHT_SELECTION_LIMIT);
  assert.deepEqual(moonlightSelectedRows([{id:1,name:"One",cmd:"ignore"},{id:2,name:"Two"}],new Set([2,999])),[{id:2,name:"Two"}]);
});
test("the actual native flow uses fixed installed client, rechecks selection and never fetches box art/admin data", () => {
  const backend=readFileSync(new URL("../src-tauri/src/moonlight_library.rs",import.meta.url),"utf8");
  const library=readFileSync(new URL("../src-tauri/src/library/mod.rs",import.meta.url),"utf8");
  const launcher=readFileSync(new URL("../src-tauri/src/launcher.rs",import.meta.url),"utf8");
  const ui=readFileSync(new URL("./components/MoonlightImport.tsx",import.meta.url),"utf8");
  assert.match(backend,/SHGetKnownFolderPath/);
  assert.match(backend,/\.args\(\["list", host, "--csv"\]\)/);
  assert.match(backend,/kill_on_drop\(true\)/);
  assert.match(backend,/Duration::from_secs\(30\)/);
  assert.match(backend,/let prepared = selected_apps\(&current, &selected\)\?/);
  assert.match(backend,/save_user_checked\(&user\)/);
  assert.doesNotMatch(backend,/reqwest::|Command::new\("cmd|Command::new\("powershell|danger_accept_invalid_certs/);
  assert.match(library,/stream_id\(&c.id\)[\s\S]*?game.tags.push\("moonlight-stream"\.into\(\)\);[\s\S]*?return game;/);
  assert.match(launcher,/!crate::moonlight_library::stream_id\(&game.source_id\)/);
  assert.match(ui,/invoke<unknown>\("list_moonlight_apps", \{ host: address \}\)/);
  assert.match(ui,/invoke<Game\[\]>\("import_moonlight_apps", \{ host, selected: picked \}\)/);
  assert.doesNotMatch(ui,/https?:\/\/|password|credential/i);
});

test("Moonlight returns to Add Game using standard modal input, hints and guarded pointer backdrop", () => {
  const ui=readFileSync(new URL("./components/MoonlightImport.tsx",import.meta.url),"utf8");
  const parent=readFileSync(new URL("./components/AddGame.tsx",import.meta.url),"utf8");
  const input=readFileSync(new URL("./input.ts",import.meta.url),"utf8");
  assert.match(ui,/if \(busy\) return "silent";\s*if \(action === "b"\) return onClose\(\);/);
  assert.match(ui,/Layer\.modal \+ 1, !hostPrompt\);/);
  assert.match(ui,/\["b", "Close"\]\]?,?\s*\],?\s*Layer\.modal \+ 1, !hostPrompt && !busy/);
  assert.match(ui,/backdropDismiss\(\(\) => \{ if \(!busy && !hostPrompt\) onClose\(\); \}\)/);
  assert.match(ui,/if \(address === null\) \{ if \(!host\) onClose\(\); \}/);
  assert.match(input,/Escape: "b"/);
  assert.match(parent,/Layer\.modal, !moonlightOpen/);
  assert.match(parent,/MoonlightImport onClose=\{\(\) => setMoonlightOpen\(false\)\}/);
  assert.doesNotMatch(ui,/<button[^>]*onClick=\{onClose\}/);
});
