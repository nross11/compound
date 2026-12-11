// Patches the prebuilt app bundle (app.js) so the Log weight tile and the
// Dashboard weight card show weights in the account's unit (lb or kg).
// Weights stay stored in lb; units.js does the converting (window.__cw etc.).
// The maintenance math still runs on lb. Exact text replacement, like
// patch-maintenance.mjs: each must match exactly once, or the script stops
// without writing. It is idempotent.
//
//   node scripts/patch-units.mjs
import { readFileSync, writeFileSync } from "node:fs";

const FILE = new URL("../app.js", import.meta.url);
let src = readFileSync(FILE, "utf8");

const MARK = "/*compound-units*/";
if (src.includes(MARK)) {
  console.log("app.js already has the units patch.");
  process.exit(0);
}

let n = 0;
function replaceOnce(find, replace, label) {
  const first = src.indexOf(find);
  if (first < 0) throw new Error(`Not found: ${label}`);
  if (src.indexOf(find, first + 1) >= 0) throw new Error(`Found more than once: ${label}`);
  src = src.slice(0, first) + replace + src.slice(first + find.length);
  n++;
}

// Log: today's weight tile (body weight, 1 decimal).
replaceOnce(
  'leading-none",children:Na.weight}),(0,w.jsx)("div",{className:"mt-1 text-[11px] text-slate-500",children:"lb"})',
  'leading-none",children:__cwa(Na.weight)}),(0,w.jsx)("div",{className:"mt-1 text-[11px] text-slate-500",children:__cu()' + MARK + '})',
  "Log weight tile"
);

// Dashboard: this week's average, the lb/wk trend, the chart and its tooltip.
replaceOnce(
  'style:{color:Lo},children:Qn[Qn.length-1].avg}),(0,w.jsx)("span",{className:"text-xs text-slate-500",children:"lb this week"})',
  'style:{color:Lo},children:__cwa(Qn[Qn.length-1].avg)}),(0,w.jsx)("span",{className:"text-xs text-slate-500",children:__cu()+" this week"})',
  "Dashboard weekly average"
);
replaceOnce(
  'children:[ko.perWeek>0?"+":"",ko.perWeek," lb/wk"]',
  'children:[ko.perWeek>0?"+":"",__cwr(ko.perWeek)," "+__cu()+"/wk"]',
  "Dashboard weekly trend"
);
replaceOnce("(wb,{data:Qn,", "(wb,{data:__cwd(Qn),", "Dashboard weight chart");
replaceOnce('[M.avg," lb avg"]', '[M.avg," "+__cu()+" avg"]', "chart tooltip (rows are already converted)");
replaceOnce(
  `'No readings yet. Type a number like "173.5" on the Food tab.`,
  `'No readings yet. Type a number like "'+(__cu()==="kg"?"78.5":"173.5")+'" on the Food tab.`,
  "Dashboard empty-state example"
);

writeFileSync(FILE, src);
console.log(`Patched app.js (${n} replacements).`);
