// Patches the prebuilt app bundle (app.js) so the Dashboard streak cards
// "heat up" as a streak grows. Exact text replacement, like patch-room.mjs:
// it must match exactly once, or the script stops without writing.
// Run it after patch-room.mjs; it is idempotent.
//
//   node scripts/patch-tiers.mjs
//
// What it does:
// - tags each streak card with its tier: cx-t0 (no streak), cx-t1 (1+ weeks),
//   cx-t2 (4+), cx-t3 (12+), cx-t4 (26+), cx-t5 (52+); theme.css styles them
// - passes the card's color to CSS as --c
// - adds cx-lvlup once when a card reaches a tier higher than any it has
//   reached on this device before, so theme.css plays one shine across it.
//   The highest tier seen per card is kept in localStorage
//   ("cx-streak-tiers"); the first visit only records, it never shines.
import { readFileSync, writeFileSync } from "node:fs";

const FILE = new URL("../app.js", import.meta.url);
let src = readFileSync(FILE, "utf8");

const MARK = "/*compound-tiers-patch*/";
if (src.includes(MARK)) {
  console.log("app.js already has the tiers patch.");
  process.exit(0);
}

function replaceOnce(find, replace, label) {
  const first = src.indexOf(find);
  if (first < 0) throw new Error(`Not found: ${label}`);
  if (src.indexOf(find, first + 1) >= 0) throw new Error(`Found more than once: ${label}`);
  src = src.slice(0, first) + replace + src.slice(first + find.length);
}

replaceOnce(
  'Gm=({icon:e,value:t,label:a,color:r,active:n})=>(0,w.jsxs)("div",{className:`cx-streak rounded-xl p-2 border ${n?"bg-slate-800/60 border-slate-700":"bg-slate-800/20 border-slate-800"}`,children:[',
  'Gm=({icon:e,value:t,label:a,color:r,active:n})=>(0,w.jsxs)("div",{className:`cx-streak cx-t${__cxTier(t)}${__cxLvl(a,t)?" cx-lvlup":""} rounded-xl p-2 border ${n?"bg-slate-800/60 border-slate-700":"bg-slate-800/20 border-slate-800"}`,style:{"--c":r},children:[',
  "streak card"
);

const HELPERS =
  'window.__cxTier=function(w){w=+w||0;return w>=52?5:w>=26?4:w>=12?3:w>=4?2:w>=1?1:0};' +
  'window.__cxLvl=(function(){var K="cx-streak-tiers",memo={},seen;' +
  'function load(){if(seen===undefined){try{seen=JSON.parse(localStorage.getItem(K)||"null")}catch(e){seen=null}}return seen}' +
  'return function(label,w){var k=String(label).replace(/[0-9.,]/g,"").trim(),t=__cxTier(w),id=k+"|"+t;' +
  'if(id in memo)return memo[id];var s=load(),first=!s;if(first)s=seen={};var prev=s[k],show=!first&&prev!=null&&t>prev;' +
  'if(prev==null||t>prev){s[k]=t;try{localStorage.setItem(K,JSON.stringify(s))}catch(e){}}' +
  'memo[id]=show;if(show)setTimeout(function(){memo[id]=false},2500);return show}})();\n';

src = MARK + HELPERS + src;
writeFileSync(FILE, src);
console.log("Patched app.js (streak tiers).");
