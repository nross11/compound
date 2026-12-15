// Patches the prebuilt app bundle (app.js) so numbers you type always win.
// Before, any logged item whose name matched a saved food (even with typed
// cal/protein, like "NZ Biltong 142/25") was recomputed from Foods. Now only
// an item that names its saved food in "food" uses the saved numbers; the
// engine (engine.js) sets "food" only for entries like "2 eggs" or "200g
// yogurt" that ask for a saved food. Exact text replacement: it must match
// exactly once, or the script stops without writing. It is idempotent.
//
//   node scripts/patch-typed-numbers.mjs
import { readFileSync, writeFileSync } from "node:fs";

const FILE = new URL("../app.js", import.meta.url);
let src = readFileSync(FILE, "utf8");

const MARK = "/*compound-typed-numbers*/";
if (src.includes(MARK)) {
  console.log("app.js already has the typed-numbers patch.");
  process.exit(0);
}

function replaceOnce(find, replace, label) {
  const first = src.indexOf(find);
  if (first < 0) throw new Error(`Not found: ${label}`);
  if (src.indexOf(find, first + 1) >= 0) throw new Error(`Found more than once: ${label}`);
  src = src.slice(0, first) + replace + src.slice(first + find.length);
}

replaceOnce(
  'let Wr=String(ct.food||ct.name||"").toLowerCase(),wt=Ae.find(Zm=>Zm.name.toLowerCase()===Wr);',
  'let Wr=String(ct.food||"").toLowerCase(),wt=Wr?Ae.find(Zm=>Zm.name.toLowerCase()===Wr):void 0;',
  "saved food lookup by food only",
);

writeFileSync(FILE, MARK + src);
console.log("Patched app.js: typed numbers win over saved foods.");
