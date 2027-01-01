import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";

const read = name => readFileSync(new URL(name, import.meta.url), "utf8");
const source = read("./artLoader.ts");
const queue = source.slice(source.indexOf("export const enum Priority"), source.indexOf("/**\n * An <img> on screen"))
  .replace("export const enum Priority { preload = 0, near = 1, now = 2 }", "const Priority = { preload: 0, near: 1, now: 2 };")
  .replace(/^export /gm, "");
function stage() {
  let now = 0, serial = 0;
  const timers = new Map(), images = [];
  class Image {
    naturalWidth = 0; naturalHeight = 0; complete = false;
    constructor() { images.push(this); }
    decode() { return new Promise((resolve, reject) => { this.resolve = resolve; this.reject = reject; }); }
    removeAttribute(name) { assert.equal(name,"src"); this.canceled=true; }
    succeed() { this.naturalWidth=170; this.naturalHeight=255; this.complete=true; this.resolve(); }
  }
  const api=Function("Image","Date","setTimeout","clearTimeout",stripTypeScriptTypes(queue)
    +"\nreturn {loadImage,hasFailed,isDecoded,Priority,entries,loading:()=>loading};")(Image,{now:()=>now},
      (fn,ms)=>{ const id=++serial; timers.set(id,{fn,at:now+ms}); return id; }, id=>timers.delete(id));
  function advance(ms) {
    const end=now+ms;
    while(true) {
      const row=[...timers].filter(([,timer])=>timer.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
      if(!row) break;
      const [id,timer]=row; timers.delete(id); now=timer.at; timer.fn();
    }
    now=end;
  }
  return {api,images,advance};
}

test("a hung decode releases queue capacity and its late completion cannot release twice", async()=>{
  const {api,images,advance}=stage();
  const first=[];
  for(let i=0;i<6;i++) first.push(api.loadImage("old"+i));
  const next=api.loadImage("new");
  assert.equal(images.length,6);
  advance(15_000);
  assert.equal(await first[0],null);
  assert.equal(images.length,7);
  assert.equal(api.loading(),1);
  assert.equal(images[0].canceled,true);
  images[0].succeed();
  await Promise.resolve();
  assert.equal(api.loading(),1);
  images[6].succeed();
  assert.equal(await next,images[6]);
  assert.equal(api.loading(),0);
});
test("transient image failure is retried after a bounded cooldown", async()=>{
  const {api,images,advance}=stage();
  const first=api.loadImage("cover");
  images[0].reject();
  assert.equal(await first,null);
  assert.equal(api.hasFailed("cover"),true);
  assert.equal(await api.loadImage("cover"),null);
  assert.equal(images.length,1);
  advance(60_000);
  const retry=api.loadImage("cover");
  assert.equal(images.length,2);
  images[1].succeed();
  assert.equal(await retry,images[1]);
  assert.equal(api.isDecoded("cover"),true);
});
test("failed URLs do not grow the cache without bound",async()=>{
  const {api,images}=stage();
  for(let i=0;i<300;i++){
    const promise=api.loadImage("missing"+i);
    images.at(-1).reject();
    await promise;
  }
  assert.equal(api.entries.size,256);
});
test("large Steam library posters use the disk thumbnail route",()=>{
  const code=source.slice(source.indexOf("const SIZED_HOSTS"),source.indexOf("/** A picture",source.indexOf("const SIZED_HOSTS")));
  const fn=Function("URL",stripTypeScriptTypes(code).replace(/^export /gm,"")+"\nreturn isRemoteArt")(URL);
  assert.equal(fn("https://cdn.cloudflare.steamstatic.com/steam/apps/3354750/library_600x900_2x.jpg"),true);
  assert.equal(fn("https://cdn.cloudflare.steamstatic.com/steam/apps/3354750/header.jpg"),false);
  assert.equal(fn("https://cdn.cloudflare.steamstatic.com/steam/apps/3354750/library_600x900.jpg"),false);
});
test("portrait thumbnail size follows the measured edge; prewarming uses matching variant",()=>{
  const code=source.slice(source.indexOf("export function thumbSrc"),source.indexOf("/** The address of a gallery"));
  const fn=Function("internals","roundUp","toSrc","isRemoteArt","isLocalArt",
    stripTypeScriptTypes(code).replace(/^export /gm,"")+"\nreturn thumbSrc;")(
    ()=>({convertFileSrc:()=>"aster-thumb://local/"}),n=>Math.ceil(n/64)*64,x=>x,()=>true,()=>false);
  assert.match(fn("https://image.test/poster",200,true),/max=256&portrait=1$/);
  assert.match(fn("https://image.test/poster",200,false),/max=256$/);
  assert.match(source,/batch\.map\(\(\[, item\]\) => item\)/);
  assert.match(source,/\[path, pixels, portrait\]/);
  assert.match(read("../src-tauri/src/lib.rs"),/items: Vec<\(String, u32, bool\)>/);
  assert.match(read("./views/Library.tsx"),/tiles\.slice\(Math\.max\(0, start - cols\), end \+ cols \* 2\)/);
});
