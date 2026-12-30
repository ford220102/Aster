import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { newsSourceCatalog } from "./newsSourceCatalog.ts";
import { removedNewsSource } from "./newsSourceName.ts";
const source = readFileSync(new URL("./controlCenterNews.ts",import.meta.url),"utf8");
const widget = readFileSync(new URL("./ControlCenterWidgets.tsx",import.meta.url),"utf8");
const excerpt=(data,start,end)=>{let from=data.indexOf(start),to=data.indexOf(end,from);assert.ok(from>=0&&to>from);return data.slice(from,to).replace(/^export /gm,"")};
// Git for Windows can check source out as CRLF. Normalize only the strings
// being inspected, never the source files or the actual selected expressions.
function selection(sourceText, widgetText) {
  const source = sourceText.replace(/\r\n/g, "\n");
  const widget = widgetText.replace(/\r\n/g, "\n");
  // Evaluate the actual selection expressions of the preview and main News widget, without React or network.
  const preview=widget.match(/const items = useMemo\(\(\) => previewHeadlines\(([^\n]+)\), \[headlines[^\n]+\);/)?.[1];
  assert.ok(preview,"preview selection not found");
  const board=widget.match(/const chosen = ([^\n]+);\n  const articles = ([\s\S]*?)\.slice\(0, 56\);/);
  assert.ok(board,"board selection and chosen declaration not found");
  const code=stripTypeScriptTypes([
    excerpt(source,"export function migrateNewsFeeds", "export function availableNewsFeeds"),
    excerpt(source,"const generalNewsSourceUrls","export function feedUrl"),
    `({headlineTopicFields,preview:(headlines,activeFeeds,topics,undecided)=>${preview},board:(headlines,feeds,topics,undecided,activeCategory)=>{const chosen=${board[1]};return ${board[2]};}})`,
  ].join("\n"));
  return runInNewContext(code,{newsSourceCatalog,removedNewsSource});
}
const variants = [selection(source, widget), selection(source.replace(/\r?\n/g,"\r\n"), widget.replace(/\r?\n/g,"\r\n"))];
const selectors = variants[0];
const uy=newsSourceCatalog.UY.map(feed=>({...feed,tags:["politics"]}));
const custom={name:"Custom",url:"https://example.test/rss"}, sportsFeed={...custom,tags:["sports"]};
const article=(key,categories,feed=uy[0])=>{const base={key,categories};return {...base,...selectors.headlineTopicFields(base,feed)}};
const general=article("general",["politics"]), sports=article("sports",["sports"],sportsFeed), tech=article("tech",["tech"]), ordinary=article("ordinary",["politics"],custom);
function assertBoth(headlines,feeds,topics,expected,undecided=false){for(const selectors of variants) for(const selected of [selectors.preview(headlines,feeds,topics,undecided),selectors.board(headlines,feeds,topics,undecided,"all")])assert.deepEqual(Array.from(selected,x=>x.key),expected)}
test("Uruguay's general papers remain when Politics is off and no selected topic exists",()=>assertBoth([general],uy,["sports"],["general"]));
test("matched sports articles do not silently include disabled general politics",()=>assertBoth([general,sports],[...uy,sportsFeed],["sports"],["sports"]));
test("a configured selected-topic feed must not be bypassed whilst empty or loading",()=>assertBoth([general],[...uy,sportsFeed],["sports"],[]));
test("unresolved custom feed discovery must not force a fallback",()=>assertBoth([general],[...uy,custom],["sports"],[],true));
test("fallback does not show explicitly disabled technology or ordinary political feed",()=>assertBoth([general,tech,ordinary],[...uy,custom],["sports"],["general"]));
test("all topics disabled or no selected feeds stay empty",()=>{assertBoth([general],uy,[],[]);assertBoth([],[],["sports"],[])});
test("no topic restriction retains all selected headlines and board category stays strict",()=>{assertBoth([general,sports],[...uy,sportsFeed],undefined,["general","sports"]);for(const selectors of variants) assert.deepEqual(Array.from(selectors.board([general,sports],[...uy,sportsFeed],undefined,false,"sports"),x=>x.key),["sports"])});
test("feed discovery truth comes from actual hook and existing FeedEntry fields",()=>{
  const match=source.match(/undecided: (feeds\.some\(\(\{ url, tags \}\) => \{[\s\S]*?\}\)),/);
  assert.ok(match,"hook did not report unresolved feeds");
  const unresolved=runInNewContext(`(feeds,headlinesByFeed)=>${match[1]}`);
  const entry=(items,loading)=>({items,loading,nextCheck:0});
  assert.equal(unresolved([custom],new Map()),true);
  assert.equal(unresolved([custom],new Map([[custom.url,entry([],true)]])),true);
  assert.equal(unresolved([custom],new Map([[custom.url,entry([],false)]])),false);
  assert.equal(unresolved([custom],new Map([[custom.url,entry([sports],true)]])),false);
  assert.equal(unresolved([sportsFeed],new Map()),false);
});
