// Patches the prebuilt app bundle (app.js) so calories and protein can be
// turned off separately (onboarding's switches; settings.trackers.calories /
// .protein false). Food as a whole still hides both. settings.js's __ct
// answers "calories" and "protein". Exact text replacement: each must match
// exactly once, or the script stops without writing. It is idempotent.
//
//   node scripts/patch-food-split.mjs
import { readFileSync, writeFileSync } from "node:fs";

const FILE = new URL("../app.js", import.meta.url);
let src = readFileSync(FILE, "utf8");

const MARK = "/*compound-food-split*/";
if (src.includes(MARK)) {
  console.log("app.js already has the food-split patch.");
  process.exit(0);
}

function replaceOnce(find, replace, label) {
  const first = src.indexOf(find);
  if (first < 0) throw new Error(`Not found: ${label}`);
  if (src.indexOf(find, first + 1) >= 0) throw new Error(`Found more than once: ${label}`);
  src = src.slice(0, first) + replace + src.slice(first + find.length);
}
const cal = (s) => s.replace('__ct("food")', '__ct("calories")');
const pro = (s) => s.replace('__ct("food")', '__ct("protein")');
function swap(find, to, label) { replaceOnce(find, to(find), label); }

// Log: calorie streak flame, calories meter, protein meter.
swap('__ct("food")&&_t.calStreak>0', cal, "log flame");
swap('__ct("food")&&(0,w.jsxs)("div",{className:"min-w-0",children:[(0,w.jsx)("div",{className:"text-2xl font-semibold tabular-nums text-teal-300 leading-none",children:Hf})', cal, "log calories");
swap('__ct("food")&&(0,w.jsxs)("div",{className:"min-w-0",children:[(0,w.jsx)("div",{className:`text-2xl font-semibold tabular-nums leading-none ${Ul>=I.proMin', pro, "log protein");
// Dashboard: streak tiles and the "this week" line.
swap('__ct("food")&&(0,w.jsx)(Gm,{icon:Yd,', cal, "tile calories");
swap('__ct("food")&&(0,w.jsx)(Gm,{icon:Zd,', pro, "tile protein");
swap('__ct("food")&&(0,w.jsxs)("span",{className:"tabular-nums",children:[_t.thisWeek.n?_t.thisWeek.avgCal', cal, "week calories");
swap('__ct("food")&&(0,w.jsxs)("span",{className:"tabular-nums",children:[_t.thisWeek.n?_t.thisWeek.avgPro', pro, "week protein");

// Dashboard: calorie/protein chart legend, target lines, bars and averages.
replaceOnce('(0,w.jsxs)("span",{className:"flex items-center gap-1.5 text-slate-400",children:[(0,w.jsx)("span",{className:"w-2.5 h-2.5 rounded-sm",style:{background:Yn}})," Calories"]})',
  '__ct("calories")&&(0,w.jsxs)("span",{className:"flex items-center gap-1.5 text-slate-400",children:[(0,w.jsx)("span",{className:"w-2.5 h-2.5 rounded-sm",style:{background:Yn}})," Calories"]})', "legend calories");
replaceOnce('(0,w.jsxs)("span",{className:"flex items-center gap-1.5 text-slate-400",children:[(0,w.jsx)("span",{className:"w-2.5 h-2.5 rounded-sm",style:{background:So}})," Protein"]})',
  '__ct("protein")&&(0,w.jsxs)("span",{className:"flex items-center gap-1.5 text-slate-400",children:[(0,w.jsx)("span",{className:"w-2.5 h-2.5 rounded-sm",style:{background:So}})," Protein"]})', "legend protein");
replaceOnce('(0,w.jsx)(Dl,{yAxisId:"cal",y:I.calTarget,', '__ct("calories")&&(0,w.jsx)(Dl,{yAxisId:"cal",y:I.calTarget,', "line calories");
replaceOnce('(0,w.jsx)(Dl,{yAxisId:"pro",y:I.proMin,', '__ct("protein")&&(0,w.jsx)(Dl,{yAxisId:"pro",y:I.proMin,', "line protein");
replaceOnce('(0,w.jsx)(us,{yAxisId:"cal",dataKey:"cal",', '__ct("calories")&&(0,w.jsx)(us,{yAxisId:"cal",dataKey:"cal",', "bars calories");
replaceOnce('(0,w.jsx)(us,{yAxisId:"pro",dataKey:"pro",', '__ct("protein")&&(0,w.jsx)(us,{yAxisId:"pro",dataKey:"pro",', "bars protein");
replaceOnce('children:[["Avg calories",CF,Yn],["Avg protein",`${IF}g`,So],[J==="daily"?"Days logged":"Weeks complete",Ao.length,"#F6EFE8"]].map(',
  'children:[__ct("calories")&&["Avg calories",CF,Yn],__ct("protein")&&["Avg protein",`${IF}g`,So],[J==="daily"?"Days logged":"Weeks complete",Ao.length,"#F6EFE8"]].filter(Boolean).map(', "averages");

writeFileSync(FILE, MARK + src);
console.log("Patched app.js: calories and protein hide separately.");
