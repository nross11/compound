/** @jsx h */
// Compound Settings screen.
// - window.__ct(name): is a tracker on? (app.js uses it to hide things)
// - window.__ctCols(area, fallback): column count for the Log stats / Dashboard tiles
// - window.__compoundOpenSettings() / __compoundCloseSettings(): the Settings tab (tab bar in app.js)
// Settings live in the log's `settings` object, next to the app's own goals.
import { h, render, Fragment } from "preact";
import { useState, useMemo, useEffect, useRef } from "preact/hooks";
import {
  MUSCLES, read as readTrain, write as writeTrain, exerciseHistory, bestSet, fmtSet, fmtSets, niceDate,
  restDefault, weightStep, fmtRest, cleanName, exerciseUsage, renameExercise, unitLabel, isKg, STEPS_LB, STEPS_KG,
} from "../train/data.js";
import { Switch } from "./onboarding.jsx";

const KEY = "foodlog:v5";
const LOCAL_BACKUP = "healthlog:local-backup";
const RELOAD_TAB = "compound:reopen-tab";

export const TRACKERS = [
  { id: "food", name: "Food", desc: "Calories and protein", color: "#5eead4" },
  { id: "training", name: "Training", desc: "Workouts, sets and personal bests", color: "#fb923c" },
  { id: "steps", name: "Steps", desc: "Your daily step count", color: "#c4b5fd" },
  { id: "weight", name: "Weight", desc: "Weigh-ins and your weekly average", color: "#7dd3fc" },
  { id: "drinking", name: "Drinking", desc: "Drinks per week", color: "#f0abfc" },
];

// Same defaults as the app (app.js), so an untouched value reads the same here.
const APP_DEFAULTS = { calTarget: 1500, proMin: 140, drinkMax: 3, calMargin: 0.1, proMargin: 0.05, stepTarget: 10000, sessionsPerWeek: 4, topOfRange: 12 };


// ---------- store ----------

function readLog() {
  try { return window.compoundStore ? window.compoundStore.read() : JSON.parse(localStorage.getItem(KEY) || "null"); }
  catch (e) { return null; }
}
function allOn() { return { food: true, training: true, steps: true, weight: true, drinking: true }; }
function trackersOf(settings) { return Object.assign(allOn(), (settings && settings.trackers) || {}); }

let cached = null;
function trackers() {
  if (!cached) cached = trackersOf((readLog() || {}).settings);
  return cached;
}
// "calories" and "protein" are parts of Food: each can be turned off on its
// own (trackers.calories / trackers.protein false), and both are off when Food is.
function isOn(t, name) {
  if (name === "calories" || name === "protein") return t.food !== false && t[name] !== false;
  return t[name] !== false;
}
window.__ct = (name) => isOn(trackers(), name);
window.__ctCols = (area, fallback) => {
  const t = trackers();
  const food = (isOn(t, "calories") ? 1 : 0) + (isOn(t, "protein") ? 1 : 0);
  const n = area === "log"
    ? food + (t.steps ? 1 : 0) + (t.weight ? 1 : 0)
    : food + (t.training ? 1 : 0) + (t.steps ? 1 : 0) + (t.drinking ? 1 : 0);
  return n || fallback;
};
// The Log tab is where food, weight, steps and drinks are entered. With only
// Training on there's nothing to log there, so app.js hides the tab and opens
// on Train. Its empty-day help text and input hint list only what's tracked.
function logParts(t) {
  return {
    food: isOn(t, "calories") || isOn(t, "protein"),
    weight: t.weight !== false,
    steps: t.steps !== false,
    drinking: t.drinking !== false,
  };
}
window.__ctLog = () => { const p = logParts(trackers()); return p.food || p.weight || p.steps || p.drinking; };
window.__ctLogHelp = () => {
  const p = logParts(trackers());
  const out = [];
  if (p.food) out.push('Log a meal with its calories/protein: "chicken bowl 650/45". Saved foods take an amount: "200g yogurt", "2 eggs".');
  const too = p.food ? " too" : "";
  if (p.weight && p.steps) out.push(`Weight and steps go here${too}: "weighed 173.5", "11,200 steps".`);
  else if (p.weight) out.push(`Weight goes here${too}: "weighed 173.5".`);
  else if (p.steps) out.push(`Steps go here${too}: "11,200 steps".`);
  if (p.drinking) out.push('Drinks work by name: "wine", "2 beers".');
  out.push('Add "yesterday" or "on nov 19" for another day, or use the arrows.');
  return out.join(" ");
};
window.__ctLogHint = () => {
  const p = logParts(trackers());
  const names = [p.food && "food", p.weight && "weight", p.steps && "steps", !p.food && p.drinking && "drinks"].filter(Boolean);
  const s = names.length > 1 ? names.slice(0, -1).join(", ") + (names.length > 2 ? "," : "") + " or " + names[names.length - 1] : (names[0] || "food");
  return s.charAt(0).toUpperCase() + s.slice(1);
};

function flush() {
  const f = window.compoundStore && window.compoundStore.flush;
  if (!f) return Promise.resolve();
  return Promise.race([Promise.resolve(f()).catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
}

function reloadTo(tab) {
  try { sessionStorage.setItem(RELOAD_TAB, tab); } catch (e) {}
  location.reload();
}
function activeTab() {
  const b = [...document.querySelectorAll("button")].find((x) => /border-amber-400/.test(x.className) && /^(Log|Train|Dashboard)$/.test(x.textContent.trim()));
  return b ? b.textContent.trim() : "Log";
}

// Writes settings into the log, syncs, then reloads so the app picks them up.
async function saveSettings(patch, { tab } = {}) {
  window.compoundStore.write((d) => {
    // goalsVersion 2 stops the app resetting workouts/week on load.
    d.settings = Object.assign({}, d.settings || {}, patch, { goalsVersion: 2 });
  });
  await flush();
  reloadTo(tab || activeTab());
}

function signedInEmail() {
  try { return JSON.parse(localStorage.getItem("healthlog:sync") || "{}").email || null; } catch (e) { return null; }
}

// ---------- small pieces ----------

function Stepper({ label, value, onChange, step, min, max, suffix, wide }) {
  const v = Number(value) || 0;
  const clamp = (x) => Math.min(max, Math.max(min, Math.round(x * 100) / 100));
  return (
    <div class={"cs-row" + (wide ? " cs-row-wide" : "")}>
      <span class="cs-row-label">{label}</span>
      <div class="cs-stepper">
        <button type="button" class="cs-step" aria-label={"Less " + label} onClick={() => onChange(clamp(v - step))}>−</button>
        <label class="cs-step-field">
          <input type="number" inputMode="decimal" value={value} aria-label={label}
            onFocus={(e) => e.target.select()}
            onInput={(e) => onChange(e.target.value === "" ? "" : Number(e.target.value))}
            onBlur={() => onChange(clamp(v))} />
          {suffix ? <span>{suffix}</span> : null}
        </label>
        <button type="button" class="cs-step" aria-label={"More " + label} onClick={() => onChange(clamp(v + step))}>+</button>
      </div>
    </div>
  );
}

function TrackerIcon({ id }) {
  const p = { width: 22, height: 22, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 1.8, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" };
  if (id === "food") return <svg {...p}><path d="M12 7c-1.5-1.5-5-1.8-6.5.8C4 10.5 5 15 7 18c1.2 1.8 2.6 3 4 2.4.6-.3 1.4-.3 2 0 1.4.6 2.8-.6 4-2.4 2-3 3-7.5 1.5-10.2C17 5.2 13.5 5.5 12 7z" /><path d="M12 7c0-2 1-3.5 3-4" /></svg>;
  if (id === "training") return <svg {...p}><path d="M6.5 6.5v11M17.5 6.5v11M3.5 9.5v5M20.5 9.5v5M6.5 12h11" /></svg>;
  if (id === "steps") return <svg {...p}><path d="M8 3c-1.7 0-3 2-3 4.5S6 12 8 12s3-1.5 3-4.5S9.7 3 8 3z" /><path d="M6 15h4v1.5a2 2 0 0 1-4 0z" /><path d="M16 7c-1.7 0-3 2-3 4.5S14 16 16 16s3-1.5 3-4.5S17.7 7 16 7z" /><path d="M14 19h4v.2a2 2 0 0 1-4 0z" /></svg>;
  if (id === "weight") return <svg {...p}><rect x="3.5" y="3.5" width="17" height="17" rx="4" /><path d="M8.5 9.5a5 5 0 0 1 7 0l-2.2 2.5h-2.6z" /></svg>;
  return <svg {...p}><path d="M8 3h8l-.5 5.5a3.5 3.5 0 0 1-7 0z" /><path d="M12 12v8M8.5 20h7" /></svg>;
}

function TrackerPicker({ value, onChange }) {
  return (
    <div class="cs-trackers">
      {TRACKERS.map((t) => {
        const on = value[t.id] !== false;
        return (
          <button type="button" class={"cs-tracker" + (on ? " on" : "")} style={on ? { borderColor: t.color } : null} aria-pressed={on}
            onClick={() => onChange(Object.assign({}, value, { [t.id]: !on }))}>
            <span class="cs-tracker-icon" style={on ? { color: t.color } : null}><TrackerIcon id={t.id} /></span>
            <span class="cs-tracker-text"><b>{t.name}</b><span>{t.desc}</span></span>
            <span class="cs-check" style={on ? { background: t.color, borderColor: t.color } : null}>
              {on ? <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#0f172a" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg> : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}

// Calories and protein each have a switch (same as onboarding). Off hides
// that number across the app; its stepper goes away until it's back on.
function FoodGoal({ on, name, onToggle, children }) {
  return (
    <div class={"cs-food-row" + (on ? "" : " off")}>
      <Switch on={on} label={"Track " + name.toLowerCase()} onChange={onToggle} />
      {on ? children : <span class="cs-row-label">{name}</span>}
    </div>
  );
}

function Targets({ t, s, set, setT }) {
  const any = TRACKERS.some((x) => t[x.id] !== false && x.id !== "weight");
  const calOn = t.calories !== false, proOn = t.protein !== false;
  const toggle = (k) => (v) => setT(Object.assign({}, t, { [k]: v }));
  return (
    <Fragment>
      {t.food !== false && (
        <section class="cs-card">
          <h3 style={{ color: "#5eead4" }}>Food</h3>
          <FoodGoal on={calOn} name="Calories" onToggle={toggle("calories")}>
            <Stepper label="Calories a day" value={s.calTarget} onChange={(v) => set({ calTarget: v })} step={50} min={800} max={6000} />
          </FoodGoal>
          <FoodGoal on={proOn} name="Protein" onToggle={toggle("protein")}>
            <Stepper label="Protein a day, at least" value={s.proMin} onChange={(v) => set({ proMin: v })} step={5} min={0} max={400} suffix="g" />
          </FoodGoal>
        </section>
      )}
      {t.training !== false && (
        <section class="cs-card">
          <h3 style={{ color: "#fb923c" }}>Training</h3>
          <Stepper label="Workouts a week" value={s.sessionsPerWeek} onChange={(v) => set({ sessionsPerWeek: v })} step={1} min={1} max={14} />
          <details class="cs-more">
            <summary>Progression</summary>
            <p class="cs-note">When every set of an exercise reaches this many reps two sessions in a row, it's flagged as ready for more weight.</p>
            <Stepper label="Top of rep range" value={s.topOfRange} onChange={(v) => set({ topOfRange: v })} step={1} min={3} max={30} suffix="reps" />
          </details>
        </section>
      )}
      {t.steps !== false && (
        <section class="cs-card">
          <h3 style={{ color: "#c4b5fd" }}>Steps</h3>
          <Stepper label="Steps a day" value={s.stepTarget} onChange={(v) => set({ stepTarget: v })} step={500} min={1000} max={40000} />
        </section>
      )}
      {t.drinking !== false && (
        <section class="cs-card">
          <h3 style={{ color: "#f0abfc" }}>Drinking</h3>
          <Stepper label="Drinks a week, at most" value={s.drinkMax} onChange={(v) => set({ drinkMax: v })} step={1} min={0} max={50} />
        </section>
      )}
      {!any && t.weight !== false && <p class="cs-note">Weight has no target. The Dashboard shows your weekly average and trend.</p>}
    </Fragment>
  );
}


// ---------- Training: default rest, weight step, exercises ----------
// These save as soon as you tap (no Save button). The app's own copy of the
// log is stale until the page reloads, so leaving Settings after a change
// reloads into the tab you picked (see __compoundCloseSettings).

const DEFAULT_RESTS = [0, 60, 90, 120, 150, 180];
const EXERCISE_RESTS = [20, 30, 45, 60, 90, 120, 150, 180];
let trainingChanged = false;

function saveTraining(mutate) {
  trainingChanged = true;
  writeTrain(mutate);
}
function restLabel(secs) { return secs ? fmtRest(secs) : "Off"; }
// "0:20" for under a minute, so every chip reads as a time.
function restChip(secs) { return secs ? Math.floor(secs / 60) + ":" + String(secs % 60).padStart(2, "0") : "Off"; }

// Weight unit for the whole app. Everything is stored in lb; units.js
// converts for display. Saves on tap, like Training.
function UnitsSection({ onChange }) {
  const kg = isKg();
  const pick = (unit) => {
    if (unit === (kg ? "kg" : "lb")) return;
    saveTraining((d) => {
      const st = Object.assign({}, d.settings || {});
      if (unit === "kg") st.unit = "kg"; else delete st.unit;
      d.settings = st;
    });
    if (window.compoundUnits) window.compoundUnits.forget();
    onChange();
  };
  return (
    <Fragment>
      <h3 class="cs-section">Units</h3>
      <div class="cs-tr-kind" role="group" aria-label="Weight unit">
        <button type="button" class={!kg ? "on" : ""} aria-pressed={!kg} onClick={() => pick("lb")}><b>LB</b><span>Pounds</span></button>
        <button type="button" class={kg ? "on" : ""} aria-pressed={kg} onClick={() => pick("kg")}><b>KG</b><span>Kilograms</span></button>
      </div>
    </Fragment>
  );
}

function TrainingSection({ onExercises }) {
  const [, tick] = useState(0);
  const [open, setOpen] = useState(null); // "rest" | "step" | null
  const data = readTrain();
  const rest = restDefault(data), step = weightStep(data);
  const kg = isKg(), U = unitLabel().toUpperCase();
  const setSetting = (patch) => {
    saveTraining((d) => { d.settings = Object.assign({}, d.settings || {}, patch); });
    setOpen(null);
    tick((n) => n + 1);
  };
  return (
    <Fragment>
      <h3 class="cs-section">Training</h3>
      <div class="cs-tr-tiles">
        <button type="button" class={"cs-tr-tile" + (open === "rest" ? " open" : "")} aria-expanded={open === "rest"} onClick={() => setOpen(open === "rest" ? null : "rest")}>
          <b>{restLabel(rest)}</b><span>Default rest between sets</span>
        </button>
        <button type="button" class={"cs-tr-tile" + (open === "step" ? " open" : "")} aria-expanded={open === "step"} onClick={() => setOpen(open === "step" ? null : "step")}>
          <b>{step}<small>{U}</small></b><span>Weight step</span>
        </button>
      </div>
      {open === "rest" && (
        <div class="cs-tr-chips" role="group" aria-label="Default rest between sets">
          {DEFAULT_RESTS.map((x) => <button type="button" key={x} class={"cs-tr-chip" + (x === rest ? " on" : "")} onClick={() => setSetting({ restSec: x })}>{restChip(x)}</button>)}
        </div>
      )}
      {open === "step" && (
        <div class="cs-tr-chips" role="group" aria-label="Weight buttons step by">
          {(kg ? STEPS_KG : STEPS_LB).map((x) => <button type="button" key={x} class={"cs-tr-chip" + (x === step ? " on" : "")} onClick={() => setSetting(kg ? { weightStepKg: x } : { weightStep: x })}>{x}<small>{U}</small></button>)}
        </div>
      )}
      <button type="button" class="cs-tr-ex" onClick={onExercises}>
        <span><b>Exercises</b><span>{(data.exercises || []).length} · browse, add, edit</span></span>
        <i aria-hidden="true">›</i>
      </button>
    </Fragment>
  );
}

function ExerciseList({ onOpen, onNew }) {
  const data = readTrain();
  const [q, setQ] = useState("");
  const all = (data.exercises || []).slice().sort((a, b) => a.name.localeCompare(b.name));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const list = all.filter((e) => words.every((w) => e.name.toLowerCase().includes(w)));
  const groups = [...MUSCLES, "Other"].map((m) => ({
    muscle: m,
    items: list.filter((e) => (m === "Other" ? !MUSCLES.includes(e.muscle) : e.muscle === m)),
  })).filter((g) => g.items.length);
  return (
    <Fragment>
      <input class="cs-tr-search" type="search" placeholder={"Search " + all.length + " exercises"} value={q} onInput={(e) => setQ(e.target.value)} aria-label="Search exercises" />
      <ul class="cs-tr-list">
        {groups.map((g) => (
          <Fragment key={g.muscle}>
            <li class="cs-tr-group">{g.muscle}</li>
            {g.items.map((e) => (
              <li key={e.name}><button type="button" onClick={() => onOpen(e.name)}><span>{e.name}</span><i aria-hidden="true">›</i></button></li>
            ))}
          </Fragment>
        ))}
        {!list.length && <li class="cs-note cs-tr-empty">No exercise matches “{q.trim()}”. <button type="button" class="cs-tr-inline" onClick={() => onNew(q)}>Add it</button></li>}
      </ul>
    </Fragment>
  );
}

function renameNote({ workouts, templates }) {
  const parts = [];
  if (workouts) parts.push("your " + workouts + " past " + (workouts === 1 ? "session" : "sessions"));
  if (templates.length) parts.push("the " + templates.join(", ") + (templates.length === 1 ? " template" : " templates"));
  if (!parts.length) return "Nothing is logged under this name yet, so only the name changes.";
  const text = parts.join(" and ");
  return text[0].toUpperCase() + text.slice(1) + (workouts + templates.length === 1 ? " moves" : " move") + " to the new name. Nothing is lost.";
}

function MuscleGrid({ value, onChange, none, disabled, half, label }) {
  return (
    <div class="cs-tr-grid" role="group" aria-label={label}>
      {none && <button type="button" class={"cs-tr-m cs-tr-none" + (!value ? " on" : "")} aria-pressed={!value} onClick={() => onChange(null)}>None</button>}
      {MUSCLES.map((m) => (
        <button type="button" key={m} disabled={m === disabled} aria-pressed={value === m}
          class={"cs-tr-m" + (value === m ? (half ? " half" : " on") : "")} onClick={() => onChange(m)}>{m}</button>
      ))}
    </div>
  );
}

// Edit an existing exercise (name, muscle, secondary, its own rest) with its
// history below, or add a new one (name, lift or hold, muscle, secondary).
function ExerciseEditor({ name, isNew, startName, onDone, setDirtyGuard }) {
  const data = readTrain();
  const ex = isNew ? null : (data.exercises || []).find((e) => e.name === name);
  const [nm, setNm] = useState(isNew ? cleanName(startName || "") : name);
  const [muscle, setMuscle] = useState(ex ? ex.muscle || null : null);
  const [secondary, setSecondary] = useState(ex ? ex.secondary || null : null);
  const [rest, setRest] = useState(ex && typeof ex.rest === "number" ? ex.rest : null);
  const [timed, setTimed] = useState(false);
  const [err, setErr] = useState(null);
  const nameRef = useRef(null);
  useEffect(() => { if (isNew && nameRef.current) nameRef.current.focus(); }, []);

  const clean = cleanName(nm);
  const renamed = !isNew && clean && clean !== name;
  const dirty = isNew ? !!clean : (renamed || muscle !== (ex.muscle || null) || secondary !== (ex.secondary || null) || rest !== (typeof ex.rest === "number" ? ex.rest : null));
  setDirtyGuard(dirty);
  const usage = useMemo(() => (renamed ? exerciseUsage(data, name) : null), [renamed]);
  const history = useMemo(() => (isNew ? [] : exerciseHistory(data, name, null)), [name]);
  const best = bestSet(history);
  const def = restDefault(data);

  const pickMuscle = (m) => { setMuscle(m); if (secondary === m) setSecondary(null); };
  const save = () => {
    if (!clean) { setErr("Give it a name."); return; }
    const clash = (data.exercises || []).find((e) => e.name.toLowerCase() === clean.toLowerCase() && e.name !== name);
    if (clash) { setErr("There's already an exercise called “" + clash.name + "”."); return; }
    saveTraining((d) => {
      if (isNew) {
        d.exercises.push({ name: clean, muscle: muscle || null, secondary: secondary || null, ...(timed ? { timed: true } : {}) });
        return;
      }
      const e = d.exercises.find((x) => x.name === name);
      if (!e) return;
      e.muscle = muscle || null;
      e.secondary = secondary || null;
      if (rest === null) delete e.rest; else e.rest = rest;
      if (renamed) renameExercise(d, name, clean);
    });
    setDirtyGuard(false);
    onDone();
  };

  return (
    <Fragment>
      <label class="cs-tr-lab" for="cs-tr-name">Name</label>
      <div class="cs-tr-namewrap" data-value={(nm || "New exercise") + " "}>
        <textarea id="cs-tr-name" ref={nameRef} class="cs-tr-name" rows={1} value={nm} placeholder="New exercise"
          onInput={(e) => { setNm(e.target.value.replace(/\n/g, "")); setErr(null); }}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.target.blur(); } }} />
      </div>
      {err && <p class="cs-status cs-bad" role="alert">{err}</p>}
      {renamed && usage && (
        <p class="cs-tr-note">
          {renameNote(usage)}
        </p>
      )}

      {isNew && (
        <Fragment>
          <h3 class="cs-section">Type · can't change later</h3>
          <div class="cs-tr-kind" role="group" aria-label="Type">
            <button type="button" class={!timed ? "on" : ""} aria-pressed={!timed} onClick={() => setTimed(false)}><b>Lift</b><span>Reps × weight</span></button>
            <button type="button" class={timed ? "on" : ""} aria-pressed={timed} onClick={() => setTimed(true)}><b>Hold</b><span>Seconds, with a timer</span></button>
          </div>
        </Fragment>
      )}

      <h3 class="cs-section">Muscle</h3>
      <MuscleGrid label="Muscle" value={muscle} onChange={pickMuscle} />
      <h3 class="cs-section">Secondary · counts as half a set</h3>
      <MuscleGrid label="Secondary muscle" value={secondary} onChange={setSecondary} none half disabled={muscle} />

      {!isNew && (
        <Fragment>
          <h3 class="cs-section">Rest between sets</h3>
          <div class="cs-tr-chips" role="group" aria-label={"Rest for " + name}>
            <button type="button" class={"cs-tr-chip cs-tr-def" + (rest === null ? " on" : "")} onClick={() => setRest(null)}>Default {restChip(def)}</button>
            {EXERCISE_RESTS.map((x) => <button type="button" key={x} class={"cs-tr-chip" + (rest === x ? " on" : "")} onClick={() => setRest(x)}>{restChip(x)}</button>)}
          </div>

          <h3 class="cs-section">History</h3>
          <div class="cs-tr-stats">
            <div><b>{history.length}</b><span>{history.length === 1 ? "Session" : "Sessions"}</span></div>
            <div><b class="amber">{best ? fmtSet(best).replace(/ (lb|kg)$/, "") : "—"}</b><span>Best set</span></div>
          </div>
          <ul class="cs-tr-hist">
            {history.map((hh) => <li key={hh.id}><span>{niceDate(hh.date)}</span><span>{fmtSets(hh.sets)}</span></li>)}
            {!history.length && <li class="cs-note">No sets logged yet.</li>}
          </ul>
        </Fragment>
      )}

      {(dirty || isNew) && (
        <div class="cs-tr-savebar">
          <button type="button" class="cs-tr-save" disabled={!clean} onClick={save}>{isNew ? "Add exercise" : "Save"}</button>
        </div>
      )}
    </Fragment>
  );
}

// ---------- backup ----------

async function copyText(text) {
  try {
    if (navigator.clipboard) {
      await Promise.race([navigator.clipboard.writeText(text), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 1500))]);
      return true;
    }
  } catch (e) {}
  try {
    const ta = document.createElement("textarea");
    ta.value = text; ta.setAttribute("readonly", "");
    Object.assign(ta.style, { position: "fixed", top: "0", left: "0", opacity: "0", fontSize: "16px" });
    document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy"); document.body.removeChild(ta); return ok;
  } catch (e) { return false; }
}

function backupText() {
  const log = readLog() || {};
  return JSON.stringify(log, null, 2);
}

function Backup() {
  const [msg, setMsg] = useState(null);
  const [shown, setShown] = useState(null);
  const [paste, setPaste] = useState("");
  const [fileName, setFileName] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  const parsed = useMemo(() => {
    if (!paste.trim()) return null;
    try {
      const b = JSON.parse(paste);
      if (!b || typeof b !== "object" || (!b.days && !b.workouts)) return { error: "No days or workouts found in that backup." };
      return { ok: b, days: Object.keys(b.days || {}).length, workouts: Object.keys(b.workouts || {}).length };
    } catch (e) { return { error: "That isn't a valid backup (not JSON)." }; }
  }, [paste]);

  const onCopy = async () => {
    const t = backupText();
    if (await copyText(t)) setMsg("Copied. Paste it somewhere safe, like Notes.");
    else { setShown(t); setMsg("Couldn't copy automatically. Select the text below and copy it."); }
  };
  const onDownload = () => {
    const blob = new Blob([backupText()], { type: "application/json" });
    const a = document.createElement("a");
    const d = new Date();
    a.href = URL.createObjectURL(blob);
    a.download = `compound-backup-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    setMsg("Downloaded.");
  };
  const onFile = (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    setFileName(f.name);
    const r = new FileReader();
    r.onload = () => { setPaste(String(r.result || "")); setConfirm(false); };
    r.readAsText(f);
  };
  const onRestore = async () => {
    if (!parsed || !parsed.ok) return;
    if (!confirm) { setConfirm(true); return; }
    setBusy(true);
    // Keep this device's current log as a safety copy before replacing it.
    try { const cur = localStorage.getItem(KEY); if (cur) localStorage.setItem(LOCAL_BACKUP, JSON.stringify({ savedAt: new Date().toISOString(), value: cur })); } catch (e) {}
    const data = parsed.ok;
    window.__compoundRestoring = true;
    try { await window.storage.set(KEY, JSON.stringify(data)); } finally { window.__compoundRestoring = false; }
    await flush();
    reloadTo("Log");
  };

  return (
    <div class="cs-backup">
      <Fragment>
          <p class="cs-note">A backup is your whole log as one block of text: days, workouts, exercises, foods and settings.</p>
          <div class="cs-btn-row">
            <button type="button" class="cs-btn-secondary" onClick={onCopy}>Copy backup</button>
            <button type="button" class="cs-btn-secondary" onClick={onDownload}>Download file</button>
          </div>
          {msg && <p class="cs-status" role="status">{msg}</p>}
          {shown && <textarea class="cs-textarea" readOnly rows={6} value={shown} onFocus={(e) => e.target.select()} />}
          <h4 class="cs-subhead">Restore</h4>
      </Fragment>
      <textarea class="cs-textarea" rows={4} placeholder="Paste a backup here" value={paste} onInput={(e) => { setPaste(e.target.value); setConfirm(false); }} aria-label="Backup to restore" />
      <label class="cs-file">
        <input type="file" accept="application/json,.json,.txt" onChange={onFile} />
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /></svg>
        <span class="cs-file-name">{fileName || "Choose a backup file"}</span>
        {fileName && <span class="cs-file-change">Change</span>}
      </label>
      {parsed && parsed.error && <p class="cs-status cs-bad" role="status">{parsed.error}</p>}
      {parsed && parsed.ok && <p class="cs-status" role="status">Found {parsed.days} days and {parsed.workouts} workouts.</p>}
      <button type="button" class={confirm ? "cs-btn-danger" : "cs-btn-primary"} disabled={!parsed || !parsed.ok || busy} onClick={onRestore}>
        {busy ? "Restoring…" : confirm ? "Tap again to replace everything" : "Replace all data with this backup"}
      </button>
      <p class="cs-note">Restoring replaces everything in your log, on every device you're signed in on. Your current log is kept on this device as a safety copy.</p>
    </div>
  );
}

// ---------- Settings screen ----------

function initialSettings(log, defaults) {
  const s = Object.assign({}, defaults, (log && log.settings) || {});
  return { calTarget: s.calTarget, proMin: s.proMin, drinkMax: s.drinkMax, calMargin: s.calMargin, proMargin: s.proMargin, stepTarget: s.stepTarget, sessionsPerWeek: s.sessionsPerWeek, topOfRange: s.topOfRange };
}
function clean(s) {
  const out = {};
  for (const k of Object.keys(s)) out[k] = Number(s[k]) || 0;
  return out;
}

function Settings() {
  const log = readLog();
  const [t, setT] = useState(trackersOf(log && log.settings));
  const [s, setS] = useState(initialSettings(log, APP_DEFAULTS));
  const [unitTick, setUnitTick] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const email = signedInEmail();
  // view: null (main) | { list: true } | { edit: name } | { add: true, start }
  const [view, setViewRaw] = useState(null);
  const bodyRef = useRef(null);
  const editDirty = useRef(false);
  const setView = (v) => {
    if (editDirty.current && !window.confirm("Discard your changes to this exercise?")) return;
    editDirty.current = false;
    setViewRaw(v);
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  };
  const guard = (d) => { editDirty.current = d; };
  // Food with both calories and protein switched off counts as off.
  const foodOn = t.food !== false && (t.calories !== false || t.protein !== false);
  const none = !TRACKERS.some((x) => (x.id === "food" ? foodOn : t[x.id] !== false));
  const set = (p) => { setS(Object.assign({}, s, p)); setDirty(true); };
  unsaved = dirty && !saving;
  const save = async () => {
    setSaving(true);
    const saved = Object.assign({}, t);
    if (!foodOn) { saved.food = false; delete saved.calories; delete saved.protein; }
    await saveSettings(Object.assign(clean(s), { trackers: saved }), { tab: t.training === false && activeTab() === "Train" ? "Log" : undefined });
  };
  if (view) {
    const title = view.list ? "Exercises" : view.add ? "New exercise" : null;
    return (
      <div class="cs-screen cs-tr-screen" role="region" aria-label={title || view.edit}>
        <header class="cs-head cs-tr-head">
          <button type="button" class="cs-tr-back" aria-label="Back" onClick={() => setView(view.list ? null : { list: true })}>‹</button>
          {view.list && <button type="button" class="cs-tr-new" onClick={() => setView({ add: true })}>+ New</button>}
        </header>
        <div class="cs-body" ref={bodyRef}>
          {title && <h1 class="cs-title">{title}</h1>}
          {view.list
            ? <ExerciseList onOpen={(n) => setView({ edit: n })} onNew={(q) => setView({ add: true, start: q })} />
            : <ExerciseEditor key={view.edit || "new"} name={view.edit} isNew={!!view.add} startName={view.start} setDirtyGuard={guard} onDone={() => setView({ list: true })} />}
        </div>
      </div>
    );
  }
  return (
    <div class="cs-screen" role="region" aria-label="Settings">
      <header class="cs-head">
        <h1 class="cs-title">Settings</h1>
      </header>
      <div class="cs-body" ref={bodyRef}>
        <h3 class="cs-section">What you track</h3>
        <p class="cs-note">Anything turned off is hidden from Log and Dashboard. Its data is kept.</p>
        <TrackerPicker value={t} onChange={(v) => { setT(v); setDirty(true); }} />
        {none && <p class="cs-status cs-bad">Pick at least one.</p>}

        <h3 class="cs-section">Targets</h3>
        <Targets t={t} s={s} set={set} setT={(v) => { setT(v); setDirty(true); }} />

        {(t.training !== false || t.weight !== false) && <UnitsSection onChange={() => setUnitTick((n) => n + 1)} />}

        {t.training !== false && <TrainingSection key={unitTick} onExercises={() => setView({ list: true })} />}

        <h3 class="cs-section">Backup</h3>
        <Backup />

        <h3 class="cs-section">Account</h3>
        <div class="cs-card cs-account">
          <span>{email ? <Fragment>Signed in as <b>{email}</b></Fragment> : "Signed in"}</span>
          {window.healthLogSignOut && <button type="button" class="cs-btn-secondary" onClick={() => window.healthLogSignOut()}>Sign out</button>}
        </div>
      </div>
      {dirty && (
        <footer class="cs-foot">
          <button type="button" class="cs-btn-primary" disabled={none || saving} onClick={save}>{saving ? "Saving…" : "Save changes"}</button>
        </footer>
      )}
    </div>
  );
}

// ---------- mounting ----------

let host = null;
function mountHost() {
  if (!host) {
    host = document.createElement("div");
    host.id = "compound-settings";
    document.body.appendChild(host);
  }
  document.documentElement.classList.add("cs-open");
  return host;
}
// Settings is a tab: the tab bar stays visible and the Settings button lights
// up while it's open (theme.css, html.cs-open). Tapping another tab closes it.
let isOpen = false;
let unsaved = false;
function close() {
  if (host) render(null, host);
  isOpen = false;
  unsaved = false;
  document.documentElement.classList.remove("cs-open");
}

window.__compoundOpenSettings = () => {
  if (isOpen) return;
  isOpen = true;
  render(<Settings />, mountHost());
};
// Called by the other tab buttons. Returns false to stay on Settings.
window.__compoundCloseSettings = () => {
  if (!isOpen) return true;
  if (unsaved && !window.confirm("Discard your unsaved Settings changes?")) return false;
  close();
  // Training changes went straight into the log; reload so the rest of the
  // app sees them, landing on the tab that was just tapped.
  if (trainingChanged) { trainingChanged = false; setTimeout(() => reloadTo(activeTab()), 60); }
  return true;
};
