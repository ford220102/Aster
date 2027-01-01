import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { discoPreviewBytes, discoPreviewDetails, previewInstallNotice, previewSpeedLabel, unverifiedPreviewDetails } from "./mockPreviewMedia.ts";
test("Disco Elysium fixture presents verified facts, not fake multiplayer or studio", () => {
  const d=discoPreviewDetails("pl-PL");
  assert.equal(discoPreviewBytes,20*1024**3);
  assert.deepEqual(d.developers,["ZA/UM"]);
  assert.equal(d.releaseDate,"2019-10-15");
  assert.deepEqual(d.features,["Jeden gracz","Obsługa kontrolera","Zapisy w chmurze","Osiągnięcia"]);
  assert.match(d.description,/Detektywistyczna/);
  assert.equal(d.trailer,null);
  assert.equal(d.metacritic,null);
});
test("preview installs disclose simulation and do not display fictional network speed",()=>{
  assert.match(previewInstallNotice("pl-PL"),/Żadne pliki gry nie są pobierane/);
  assert.equal(previewSpeedLabel("pl-PL"),"Symulowany postęp");
  assert.equal(unverifiedPreviewDetails("pl").userScore,null);
  const dialog=readFileSync(new URL("./components/StoreInstallDialog.tsx",import.meta.url),"utf8");
  const stats=readFileSync(new URL("./components/Stat.tsx",import.meta.url),"utf8");
  assert.ok(dialog.includes("externalStorePreview &&"));
  assert.ok(stats.includes('!externalStorePreview && !!install.speed'));
});
