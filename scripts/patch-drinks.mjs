// Patches the prebuilt app bundle (app.js) so the weekly drinks number counts
// drinks, not entries. app.js has no source in this repo, so these are exact
// text replacements in the same style as patch-theme.mjs. Each must match
// exactly once, or the script stops without writing. It is idempotent.
//
//   node scripts/patch-drinks.mjs
//
// What it does:
// - an alcohol entry counts as the number of drinks it holds: a saved food's
//   quantity ("Martini x2"), else a count read from its name ("wine (3
//   glasses)", "Two Pacificos", "5 glasses of wine"), "bottle of wine" = 5,
//   otherwise 1. Counts above 12 are ignored (they're sizes like "330ml").
// - today's drinks count toward this week right away. Calorie and protein
//   averages still skip today, since the day isn't finished.
import { readFileSync, writeFileSync } from "node:fs";

const FILE = new URL("../app.js", import.meta.url);
let src = readFileSync(FILE, "utf8");

const MARK = "/*compound-drinks-patch*/";
if (src.includes(MARK)) {
  console.log("app.js already has the drinks patch.");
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

const COUNT = `(e=>{if(!e||!e.alcohol)return 0;if(e.unit==="unit"&&Number(e.qty)>0)return Math.max(1,Math.round(Number(e.qty)));` +
  `let t=String(e.name||"").toLowerCase(),w={a:1,an:1,one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,eleven:11,twelve:12},` +
  `m=t.match(/\\b(\\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\\s+(?:x\\s+)?(?:glass|glasses|pints?|cans?|bottles?|shots?|drinks?|beers?|ipas?|lagers?|ales?|ciders?|wines?|cocktails?|martinis?|margaritas?|negronis?|seltzers?|claws?|spritz(?:es)?|[a-z]+s)\\b/)||t.match(/^(\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\\b/)||t.match(/(?:x|\\xD7)\\s*(\\d+)\\b/),` +
  `c=m?(/^\\d/.test(m[1])?Number(m[1]):w[m[1]]):1;` +
  `if(/\\bbottles?\\b/.test(t)&&/wine|prosecco|champagne|cava/.test(t))c*=5;return c>=1&&c<=60?c:1})`;

replaceOnce(
  "drinks:T.entries.filter(M=>M.alcohol).length",
  `drinks:T.entries.reduce((M,j)=>M+${COUNT}(j),0)${MARK}`,
  "per-day drink count"
);

replaceOnce(
  "for(let[C,T]of Object.entries(Vl)){if(C===Re)continue;let M=Ka(C);b[M]||(b[M]={cal:0,pro:0,drinks:0,n:0}),b[M].cal+=T.cal",
  "for(let[C,T]of Object.entries(Vl)){let M=Ka(C);if(b[M]||(b[M]={cal:0,pro:0,drinks:0,n:0}),C===Re){b[M].drinks+=T.drinks;continue}b[M].cal+=T.cal",
  "count today's drinks in the week"
);

replaceOnce(
  "avgCal:Math.round(b[C].cal/b[C].n),avgPro:Math.round(b[C].pro/b[C].n)",
  "avgCal:Math.round(b[C].cal/(b[C].n||1)),avgPro:Math.round(b[C].pro/(b[C].n||1))",
  "no NaN averages when only today is logged"
);

replaceOnce(
  'children:"This week, completed days:"',
  'children:"This week:"',
  "this-week label"
);
replaceOnce('[_t.thisWeek.avgCal," cal avg"]', '[_t.thisWeek.n?_t.thisWeek.avgCal:"\\u2013"," cal avg"]', "cal avg dash");
replaceOnce('[_t.thisWeek.avgPro,"g protein avg"]', '[_t.thisWeek.n?_t.thisWeek.avgPro:"\\u2013","g protein avg"]', "pro avg dash");

replaceOnce('children:"today excluded"', 'children:"averages skip today"', "today note");

writeFileSync(FILE, src);
console.log(`Patched app.js (${n} replacements).`);
