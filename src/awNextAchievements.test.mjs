import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { parseAwNextReport } from "./awNextAchievements.ts";

const NOW = 1_800_000_000_000;
const gameName = "Example owned game";
const frame = () => ({
  cmd: "bridge-game", id: "aster-local-game", bridge: 1, found: true,
  game: { id: "game-123", name: gameName, total: 2, unlocked: 1, achievements: [
    { id: "first", name: "One", description: "Unlocked", hidden: true, unlocked: true,
      rarity: 12.5, unlockedAt: NOW / 1000 - 20, icon: "https://external.invalid/pixel.png" },
    { id: "last", name: "Two", description: "", hidden: false, unlocked: false,
      progress: { current: 6, max: 50 }, unlockedAt: 0, iconLocked: "file:///private.txt" },
  ] },
});
const parse = (value, expected = gameName) => parseAwNextReport(JSON.stringify(value), expected, NOW);
test("documented bridge v1 report maps actual flags, date, progress and rarity without icon requests", () => {
  const report = parse(frame());
  assert.equal(report.id, "game-123");
  assert.equal(report.name, gameName);
  assert.deepEqual(report.achievements, [
    { providerId: "aw-next:game-123:first", name: "One", description: "Unlocked", icon: null,
      rarity: 12.5, unlocked: true, unlockedAt: NOW/1000-20, secret: true, progress: null },
    { providerId: "aw-next:game-123:last", name: "Two", description: "", icon: null,
      rarity: null, unlocked: false, unlockedAt: null, secret: false, progress:{current:6,target:50} },
  ]);
  assert.equal(parse(frame(), "EXAMPLE OWNED GAME").name, gameName);
});
test("no rows for wrong correlation, bridge, found status, name or non-JSON", () => {
  for (const [k,v] of [["cmd","notification"],["id","other"],["bridge",2],["found",false]]) {
    const f=frame(); f[k]=v; assert.equal(parse(f),null);
  }
  assert.equal(parse(frame(),"Different game"),null);
  assert.equal(parseAwNextReport("not JSON",gameName,NOW),null);
  assert.equal(parseAwNextReport("x".repeat(512*1024+1),gameName,NOW),null);
});
test("count mismatch, duplicate or untrusted row IDs and nonliteral flags reject entire response", () => {
  for (const modify of [
    f=>f.game.total=3,f=>f.game.unlocked=2,f=>f.game.unlocked=-1,f=>f.game.unlocked=0.5,
    f=>f.game.achievements[1].id="first",f=>f.game.achievements[0].id="",
    f=>f.game.id="\n",f=>f.game.achievements[1].id="last\n",
    f=>f.game.achievements[0].unlocked="true",f=>f.game.achievements[0].hidden=1,
    f=>delete f.game.achievements[0].name,f=>f.game.achievements[1].description="x".repeat(4097),
  ]) { const f=frame(); modify(f); assert.equal(parse(f),null); }
});
test("invalid rarity, dates and counter progress do not fabricate unlock information", () => {
  for (const modify of [
    f=>f.game.achievements[0].rarity=101,f=>f.game.achievements[0].rarity=-1,
    f=>f.game.achievements[0].rarity="12",f=>f.game.achievements[0].unlockedAt=NOW/1000+60,
    f=>f.game.achievements[1].unlockedAt=NOW/1000-20,
    f=>f.game.achievements[1].progress={current:51,max:50},
    f=>f.game.achievements[1].progress={current:0,max:0},
  ]) { const f=frame(); modify(f); assert.equal(parse(f),null); }
});
test("known empty report stays empty; unknown statuses are not guessed", () => {
  const f=frame(); f.game.total=0;f.game.unlocked=0;f.game.achievements=[];
  assert.deepEqual(parse(f).achievements,[]);
  f.game.total=5001;
  assert.equal(parse(f),null);
});
test("the actual native and UI source implements only an explicit bounded local read", () => {
  const native=readFileSync(new URL("../src-tauri/src/aw_next.rs",import.meta.url),"utf8");
  const view=readFileSync(new URL("./components/AwNextAchievementRead.tsx",import.meta.url),"utf8");
  const details=readFileSync(new URL("./views/Details.tsx",import.meta.url),"utf8");
  assert.match(native,/Ipv4Addr::LOCALHOST, 8082/);
  assert.match(native,/TcpStream::connect\(address\)/);
  assert.match(native,/client_async_with_config/);
  assert.match(native,/Duration::from_secs\(3\)/);
  assert.match(native,/for _ in 0\.\.32/);
  assert.match(native,/game\.source == "custom"/);
  assert.doesNotMatch(native,/connect_async\(|reqwest::|std::process::Command|\.accounts\b|\.user\b/);
  assert.match(view,/invoke<string>\("read_aw_next_local_game", \{ id: game\.id \}\)/);
  assert.match(view,/achievements: undefined/);
  assert.doesNotMatch(view,/\brememberAchievements\(|\bpatchAster\(|\bsetState\(/);
  assert.match(details,/run: \(\) => setAwNextOpen\(true\)/);
  assert.match(details,/awNextOpen && <AwNextAchievementRead/);
});
