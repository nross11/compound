// Patches the prebuilt app bundle (app.js) so "Your actual maintenance" uses
// a trend line through every weigh-in instead of first-week vs last-week
// averages. Exact text replacement, like patch-drinks.mjs: each must match
// exactly once, or the script stops without writing. It is idempotent.
//
//   node scripts/patch-maintenance.mjs
//
// Why: the old math compared the first week's average weight with the latest
// week's. As soon as a new week got its first weigh-in, that single reading
// became the whole "last week" and moved maintenance ~33 cal per lb.
// Now: least-squares slope (lb/day) of all weigh-ins from the first weigh-in
// week through today; maintenance = mean logged calories - slope * 3500.
// The intake window, the 14-day / 10-day minimums, and the lb/wk figure are
// unchanged.
import { readFileSync, writeFileSync } from "node:fs";

const FILE = new URL("../app.js", import.meta.url);
let src = readFileSync(FILE, "utf8");

const MARK = "/*compound-maintenance-trend*/";
if (src.includes(MARK)) {
  console.log("app.js already has the maintenance trend patch.");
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

replaceOnce(
  "let ue=null;if(T>=14&&K.length>=10){let ce=K.reduce((je,Ae)=>je+Ae,0)/K.length;ue=Math.round(ce-M*3500/T)}",
  "let ue=null;if(T>=14&&K.length>=10){let ce=K.reduce((je,Ae)=>je+Ae,0)/K.length," +
    "P=Object.entries(E).filter(([d,v])=>v&&v.weight!=null&&d>=b.week&&d<=ua()).map(([d,v])=>[new Date(d)/864e5,+v.weight]).filter(p=>isFinite(p[1]));" +
    "if(P.length>=2){let mx=P.reduce((s,p)=>s+p[0],0)/P.length,my=P.reduce((s,p)=>s+p[1],0)/P.length,sxx=0,sxy=0;" +
    "for(let[x,y]of P)sxx+=(x-mx)*(x-mx),sxy+=(x-mx)*(y-my);if(sxx>0)ue=Math.round(ce-sxy/sxx*3500)}}" + MARK,
  "maintenance from weight trend line"
);

replaceOnce("tdee:ue}},[Qn,Vl])", "tdee:ue}},[Qn,Vl,E])", "recompute when weigh-ins change");

writeFileSync(FILE, src);
console.log(`Patched app.js (${n} replacements).`);
