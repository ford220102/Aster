import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { addWish, removeWish, wishFromIgdb, readWishlist, wishlistHas, igdbWishlistResults } from "./wishlist.ts";
const first={key:"12",title:"Łódź",year:2021,cover:"file:///etc/passwd",details:{executable:"fake",owned:true}};
const second={key:"13",title:"Łódź",year:2022};
test("wishlist accepts stable public IGDB metadata only and never creates fake owned or playable Game", () => {
  const clean=wishFromIgdb(first);
  assert.deepEqual(clean,{id:"igdb:12",title:"Łódź",year:2021});
  assert.equal(wishFromIgdb({key:"0",title:"bad"}),null);
  for (const key of ["01","-1","1/2","constructor",null]) assert.equal(wishFromIgdb({key,title:"Bad"}),null);
  for (const title of ["","trim ","\x01 bad"]) assert.equal(wishFromIgdb({key:"12",title}),null);
  assert.deepEqual(wishFromIgdb({key:"12",title:"Game",year:1}),{id:"igdb:12",title:"Game"});
  assert.deepEqual(wishFromIgdb({key:"12",title:"Fate/stay night"}),{id:"igdb:12",title:"Fate/stay night"});
  for(const title of ["file:///private.txt","C:/private.txt","https://example.test/"]) assert.equal(wishFromIgdb({key:"12",title}),null);
});
test("explicit add is idempotent and duplicate titles with different IGDB IDs remain distinct", () => {
  let saved=addWish(undefined,wishFromIgdb(first));const previous=Object.freeze(saved);
  assert.equal(addWish(previous,{id:"igdb:12",title:"Replacement"}),previous);
  saved=addWish(previous,wishFromIgdb(second));
  assert.equal(readWishlist(previous).length,1);
  assert.deepEqual(readWishlist(saved).map(item=>item.id),["igdb:12","igdb:13"]);
  assert.equal(wishlistHas(saved,"igdb:12"),true);
});
test("remove only the explicitly selected record; inherited, forged IDs and invalid metadata are ignored", () => {
  const saved=addWish(addWish(undefined,wishFromIgdb(first)),wishFromIgdb(second));
  const updated=removeWish(saved,"igdb:12");
  assert.deepEqual(readWishlist(updated),[wishFromIgdb(second)]);
  assert.equal(readWishlist(saved).length,2);
  assert.equal(removeWish(updated,"igdb:99"),updated);
  assert.deepEqual(readWishlist({"igdb:12":{id:"igdb:99",title:"Wrong"},"__proto__":{title:"Bad"}}),[]);
  assert.deepEqual(readWishlist(Object.create({"igdb:1":{id:"igdb:1",title:"Inherited"}})),[]);
});
test("provider results deduplicate only IDs and drop invalid records", () => {
  assert.deepEqual(igdbWishlistResults([first,second,first,{key:"",title:"Bad"}]),[wishFromIgdb(first),wishFromIgdb(second)]);
});
test("Library Wishlist routes to dedicated controller-editable panel instead of catalog/ownership/launch actions", () => {
  const panel=readFileSync(new URL("./components/WishlistPanel.tsx",import.meta.url),"utf8");
  const library=readFileSync(new URL("./views/Library.tsx",import.meta.url),"utf8");
  assert.match(library,/filter.id === "wishlist" \? <WishlistPanel active=\{active\}/);
  assert.match(library,/filter.id === "wishlist" && a !== "lb" && a !== "rb"/);
  assert.match(panel,/api.metadataSourceSearch\("igdb", term, locale\(\)\)/);
  assert.match(panel,/if \(!active \|\| term.length < 2\) return;/);
  assert.match(panel,/response\?\.key === key/);
  assert.match(panel,/if \(live\) setResponse/);
  assert.match(panel,/if \(action === "a" && !repeat\) return activate\(\)/);
  assert.match(panel,/action === "up" \|\| action === "down"/);
  assert.match(panel,/InlineKeyboard/);
  assert.doesNotMatch(panel,/addCustomGame|openGameDetails|launchGame|installGame|setGameAssociation/);
});
