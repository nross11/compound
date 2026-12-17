// Patches the prebuilt app bundle (app.js) so the Log tab fits what the user
// tracks. With only Training on, the Log tab is hidden and the app opens on
// Train. The empty-day help text and the input hint list only the trackers
// that are on. settings.js supplies __ctLog, __ctLogHelp and __ctLogHint.
// Exact text replacement: each must match exactly once, or the script stops
// without writing. It is idempotent. Run after patch-app.mjs.
//
//   node scripts/patch-log-tab.mjs
import { readFileSync, writeFileSync } from "node:fs";

const FILE = new URL("../app.js", import.meta.url);
let src = readFileSync(FILE, "utf8");

const MARK = "/*compound-log-tab*/";
if (src.includes(MARK)) {
  console.log("app.js already has the log-tab patch.");
  process.exit(0);
}

function replaceOnce(find, replace, label) {
  const first = src.indexOf(find);
  if (first < 0) throw new Error(`Not found: ${label}`);
  if (src.indexOf(find, first + 1) >= 0) throw new Error(`Found more than once: ${label}`);
  src = src.slice(0, first) + replace + src.slice(first + find.length);
}

const HELP = `'Log a meal with its calories/protein: "chicken bowl 650/45". Saved foods take an amount: "200g yogurt", "2 eggs". Weight and steps go here too: "weighed 173.5", "11,200 steps". Drinks work by name: "wine", "2 beers". Add "yesterday" or "on nov 19" for another day, or use the arrows.'`;

// Fallbacks so the app still runs as before if settings.js didn't load.
src = MARK + `window.__ctLog=window.__ctLog||function(){return!0};window.__ctLogHelp=window.__ctLogHelp||function(){return ${HELP}};window.__ctLogHint=window.__ctLogHint||function(){return"Food, weight, or steps"};\n` + src;

// Tab bar: Log shows only when something it logs is on.
replaceOnce('.filter(([b])=>b!=="train"||__ct("training"))',
  '.filter(([b])=>b==="train"?__ct("training"):b!=="log"||__ctLog())', "tab filter");
// Starting tab: Train when Log is hidden.
replaceOnce('[a,r]=(0,se.useState)("log")', '[a,r]=(0,se.useState)(()=>__ctLog()?"log":"train")', "start tab");
// Empty-day help text and the input hint.
replaceOnce(`children:${HELP}`, "children:__ctLogHelp()", "help text");
replaceOnce('placeholder:U===ua()?"Food, weight, or steps"', 'placeholder:U===ua()?__ctLogHint()', "input hint");

writeFileSync(FILE, src);
console.log("Patched app.js for the Log tab.");
