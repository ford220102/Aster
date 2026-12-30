import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { newsSourceCatalog } from "./newsSourceCatalog.ts";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("./controlCenterNews.ts", import.meta.url), "utf8");
const excerpt = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start))).replace(/^export /gm, "");
const code = stripTypeScriptTypes([
  excerpt("const generalNewsSourceUrls", "export function feedUrl"),
  "({ headlineTopicFields, mergeNewsHeadlineTopics, showsNewsTopic })",
].join("\n"));
const { headlineTopicFields, mergeNewsHeadlineTopics, showsNewsTopic } = runInNewContext(code, { newsSourceCatalog });
const uy = newsSourceCatalog.UY;
const article = (categories = ["politics"]) => ({ categories });
const fromFeed = (item, feed) => ({ ...item, ...headlineTopicFields(item, feed) });

test("all four Uruguay general newspapers remain available with politics disabled", () => {
  assert.equal(uy.length, 4);
  for (const feed of uy) {
    const item = fromFeed(article(), { url: feed.url, tags: ["politics"] });
    assert.equal(item.generalSource, true);
    assert.equal(showsNewsTopic(item, ["sports"]), true);
    assert.equal(showsNewsTopic(item, undefined), true);
    assert.equal(showsNewsTopic(item, []), false);
  }
});
test("general sources retain actual item topic labels for explicit category tabs", () => {
  const item = fromFeed(article(["tech"]), uy[0]);
  assert.deepEqual([...item.categories], ["tech"]);
  assert.equal(item.categories.includes("politics"), false);
});
test("ordinary political and custom feeds do not bypass disabled topics", () => {
  const item = fromFeed(article(), { url: "https://example.test/rss", tags: ["politics"] });
  assert.equal(item.generalSource, false);
  assert.equal(showsNewsTopic(item, ["sports"]), false);
  assert.equal(showsNewsTopic(item, ["politics"]), true);
});
test("historical feeds provide configured tags only where item categories are missing", () => {
  assert.deepEqual([...fromFeed(article([]), { url: uy[0].url, tags: ["politics"] }).categories], ["politics"]);
  assert.deepEqual([...fromFeed(article(["tech"]), { url: uy[0].url, tags: ["politics"] }).categories], ["tech"]);
});
test("duplicate articles preserve general-source eligibility regardless of source order", () => {
  const general = fromFeed(article(), uy[0]);
  const ordinary = fromFeed(article(["sports"]), { url: "https://example.test/rss" });
  for (const [a,b] of [[general,ordinary],[ordinary,general]]) {
    const merged = mergeNewsHeadlineTopics(a,b);
    assert.equal(merged.generalSource,true);
    assert.deepEqual([...merged.categories].sort(),["politics","sports"]);
    assert.equal(showsNewsTopic(merged,["tech"]),true);
  }
});
test("source classifier does not rewrite user-selected feeds or resurrect opted-out ones", () => {
  // The actual aggregation only maps the original configured list and keeps empty lists empty.
  assert.match(source, /const feeds = useMemo\(\(\) => migrateNewsFeeds\(configured\), \[configured\]\)/);
  assert.match(source, /const items = feeds\.flatMap\(\(feed\) =>/);
  assert.match(source, /\.\.\.headlineTopicFields\(item, feed\)/);
  assert.match(source, /\.\.\.mergeNewsHeadlineTopics\(first, item\)/);
  const selected = [uy[1]];
  assert.deepEqual(selected.map(feed => fromFeed(article(),feed)).map(item => item.generalSource),[true]);
  assert.deepEqual([].map(feed => fromFeed(article(),feed)),[]);
});
