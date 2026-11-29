// Patches the prebuilt app bundle (app.js) to give each tab more room and to
// make Settings a real tab. Exact text replacements, like patch-theme.mjs:
// each must match exactly once, or the script stops without writing.
// Run it after patch-theme.mjs; it is idempotent.
//
//   node scripts/patch-room.mjs
//
// What it does:
// - Log: the day ("Today", "Yesterday", "Wed, Nov 26") becomes the big title,
//   between the day arrows, replacing the separate date row and the
//   "Today's numbers" title
// - Log: tags the steps and weight meters so theme.css can put them side by side
// - Tab bar: Log/Train/Dashboard close Settings first (settings.js may ask
//   before discarding unsaved changes)
// - Dashboard: tags the streak cards so theme.css can put each icon top-right,
//   level with the top of the number (separate mark, so it can be added to an
//   app.js that already has the rest)
import { readFileSync, writeFileSync } from "node:fs";

const FILE = new URL("../app.js", import.meta.url);
let src = readFileSync(FILE, "utf8");

const MARK = "/*compound-room-patch*/";
const MARK2 = "/*compound-streak-patch*/";
const hasRoom = src.includes(MARK);
const hasStreak = src.includes(MARK2);
if (hasRoom && hasStreak) {
  console.log("app.js already has the room patch.");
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

if (!hasRoom) {
// Tab buttons close Settings before switching.
replaceOnce(
  '(0,w.jsx)("button",{onClick:()=>r(b),className:`flex-1 py-3',
  '(0,w.jsx)("button",{onClick:()=>{if(window.__compoundCloseSettings&&!window.__compoundCloseSettings())return;r(b)},className:`flex-1 py-3',
  "tab buttons"
);

// Log header: day title between the arrows, streak + Foods on the right.
replaceOnce(
  '(0,w.jsxs)("div",{className:"flex items-center justify-between mb-3",children:[(0,w.jsx)("button",{onClick:()=>te(la(U,-1))',
  '(0,w.jsxs)("div",{className:"cx-dayrow",children:[(0,w.jsxs)("div",{className:"cx-daynav",children:[(0,w.jsx)("button",{onClick:()=>te(la(U,-1))',
  "day row start"
);
replaceOnce(
  '(0,w.jsxs)("div",{className:"flex items-center gap-3",children:[(0,w.jsx)("span",{className:"text-sm font-medium text-slate-300",children:Gr(U)}),__ct("food")&&_t.calStreak>0',
  '(0,w.jsx)("h1",{className:"cx-day",children:Gr(U)}),(0,w.jsx)("button",{onClick:()=>te(la(U,1)),disabled:U>=ua(),className:"p-1.5 rounded-lg text-slate-500 hover:text-slate-200 hover:bg-slate-800 disabled:opacity-25 focus:outline-none focus:ring-2 focus:ring-amber-400","aria-label":"Next day",children:(0,w.jsx)(mi,{size:18})})]}),(0,w.jsxs)("div",{className:"cx-dayside",children:[__ct("food")&&_t.calStreak>0',
  "day title"
);
replaceOnce(
  ',children:"Foods"})]}),(0,w.jsx)("button",{onClick:()=>te(la(U,1)),disabled:U>=ua(),className:"p-1.5 -mr-1.5 rounded-lg text-slate-500 hover:text-slate-200 hover:bg-slate-800 disabled:opacity-25 focus:outline-none focus:ring-2 focus:ring-amber-400","aria-label":"Next day",children:(0,w.jsx)(mi,{size:18})})]}),(0,w.jsx)("h1",{className:"cx-title",children:Gr(U)==="Today"?"Today\'s numbers":Gr(U)}),',
  ',children:"Foods"})]})]}),',
  "day row end"
);

// Steps and weight share a row.
replaceOnce('__ct("steps")&&(0,w.jsxs)("div",{className:"min-w-0",children:[Na.steps==null', '__ct("steps")&&(0,w.jsxs)("div",{className:"cx-m-half cx-m-steps min-w-0",children:[Na.steps==null', "steps meter");
replaceOnce('__ct("weight")&&(0,w.jsxs)("div",{className:"min-w-0",children:[Na.weight==null', '__ct("weight")&&(0,w.jsxs)("div",{className:"cx-m-half cx-m-weight min-w-0",children:[Na.weight==null', "weight meter");

src = MARK + src;
}

if (!hasStreak) {
  replaceOnce(
    'Gm=({icon:e,value:t,label:a,color:r,active:n})=>(0,w.jsxs)("div",{className:`rounded-xl p-2 border',
    'Gm=({icon:e,value:t,label:a,color:r,active:n})=>(0,w.jsxs)("div",{className:`cx-streak rounded-xl p-2 border',
    "streak card"
  );
  src = MARK2 + src;
}
writeFileSync(FILE, src);
console.log(`Patched app.js (${n} replacements).`);
