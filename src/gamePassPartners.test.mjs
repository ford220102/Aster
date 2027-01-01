import test from "node:test";
import assert from "node:assert/strict";
import { gamePassPartner, partnerLibrary, xboxPassCollectionIds } from "./gamePassPartners.ts";

const listing = { source: "xbox", id: "gamepass:9PDNF24PP2V2", name: "Assassin’s Creed® Odyssey", tags: ["external", "partner:ubisoft"] };
const product = (source, id, installed = false, name = "Assassin's Creed Odyssey (PC)") =>
  ({ id: source + ":" + id, sourceId: id, source, name, installed });

test("route the offer through the partner and ignore the Xbox stub", () => {
  const match = partnerLibrary([product("xbox", "stub", true), product("ea", "1", true), product("ubisoft", "2")]);
  assert.equal(match(listing)?.id, "ubisoft:2");
  assert.equal(match({ ...listing, tags: [] }), undefined);
  assert.equal(match({ ...listing, tags: ["external"] }), undefined);
});

test("ambiguous offers, other editions and unrelated games stay on the publisher handoff", () => {
  const copies = [product("ubisoft", "1"), product("ubisoft", "2")];
  assert.equal(partnerLibrary(copies)(listing), undefined);
  assert.equal(partnerLibrary([...copies, product("ubisoft", "3", true)])(listing)?.id, "ubisoft:3");
  assert.equal(partnerLibrary([copies[0]])({ ...listing, name: listing.name + " Deluxe Edition" }), undefined);
  assert.equal(partnerLibrary([copies[0]])({ ...listing, name: listing.name + " 2" }), undefined);
});

test("EA Play metadata only routes entries without a Windows payload", () => {
  const match = partnerLibrary([product("ea", "4", false, "FIFA 23™ Standard Edition")]);
  assert.equal(match({ name: "FIFA 23", tags: ["external", "eaplay"] })?.id, "ea:4");
  assert.equal(match({ name: "FIFA 23", tags: ["eaplay"] }), undefined);
  assert.equal(gamePassPartner({ tags: ["external", "partner:battlenet"] }), "battlenet");
  assert.equal(gamePassPartner({ tags: ["external", "partner:riot"] }), "riot");
});

test("owned publisher games remain visible in their store collections when also on Game Pass", () => {
  const battlefield = product("ea", "Origin.OFR.test", false, "Battlefield 6");
  const matched = partnerLibrary([battlefield])({source: "xbox", name: "Battlefield 6", tags: ["external", "eaplay"]});
  assert.equal(matched, battlefield);
  const xbox = product("xbox", "pkg", false, "Xbox game");
  const ubisoft = product("ubisoft", "ubi", true);
  const battle = product("battlenet", "bnet", false);
  const exclusions = xboxPassCollectionIds([matched, xbox, ubisoft, battle]);
  assert.deepEqual([...exclusions], [xbox.id]);
  assert.deepEqual([battlefield, ubisoft, battle].filter(g => !exclusions.has(g.id)), [battlefield, ubisoft, battle]);
});
