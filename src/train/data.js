// Data helpers for the Train screen. Works on the same log object the rest
// of the app uses: { exercises, templates, workouts, ... } stored under
// "foodlog:v5". Workouts look like:
//   { date, template, start, end, closed, sets: [{ id, exercise, reps, weight, unit }], order? }

export const MUSCLES = ["Chest", "Back", "Shoulders", "Biceps", "Triceps", "Legs", "Core"];

export function store() {
  return window.compoundStore;
}

// A brand-new log may not have saved the app's default exercises and
// templates yet; fall back to the app's built-in defaults.
export function read() {
  const data = store().read() || {};
  if (!Array.isArray(data.templates) || !data.templates.length) data.templates = window.__compoundDefaultTemplates || [];
  if (!Array.isArray(data.exercises) || !data.exercises.length) data.exercises = window.__compoundDefaultExercises || [];
  return data;
}

export function write(mutate) {
  return store().write((data) => {
    const added = [];
    data.workouts = data.workouts || {};
    if (!Array.isArray(data.exercises) || !data.exercises.length) data.exercises = JSON.parse(JSON.stringify(window.__compoundDefaultExercises || []));
    if (!Array.isArray(data.templates) || !data.templates.length) data.templates = JSON.parse(JSON.stringify(window.__compoundDefaultTemplates || []));
    mutate(data);
  });
}

export function uid() {
  return Math.random().toString(36).slice(2, 9);
}

export function todayIso() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

export function niceDate(iso, opts) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  const today = todayIso();
  if (iso === today) return "Today";
  const yd = new Date(); yd.setDate(yd.getDate() - 1);
  if (date.toDateString() === yd.toDateString()) return "Yesterday";
  return date.toLocaleDateString("en-US", opts || { weekday: "short", month: "short", day: "numeric" });
}

export function sortedWorkouts(data) {
  return Object.entries(data.workouts || {})
    .map(([id, w]) => ({ id, ...w }))
    .sort((a, b) => (b.date || "").localeCompare(a.date || "") || (b.start || 0) - (a.start || 0));
}

export function openWorkout(data) {
  return sortedWorkouts(data).find((w) => !w.closed && w.date === todayIso()) || null;
}

export function exerciseInfo(data, name) {
  return (data.exercises || []).find((e) => e.name === name) || { name, muscle: null };
}

export function isTimed(data, name) {
  return !!exerciseInfo(data, name).timed;
}

// Exercises shown in a workout, in order: saved order, else template order,
// plus anything logged that isn't listed.
export function workoutExercises(data, w) {
  const tpl = (data.templates || []).find((t) => t.id === w.template);
  const base = Array.isArray(w.order) ? w.order : tpl ? tpl.exercises : [];
  const list = [...base];
  for (const s of w.sets || []) if (!list.includes(s.exercise)) list.push(s.exercise);
  return list;
}

export function templateName(data, id) {
  if (!id) return "Freestyle";
  const t = (data.templates || []).find((x) => x.id === id);
  return t ? t.name : "Workout";
}

// Estimated one-rep max (Epley). Bodyweight/timed sets score by reps/seconds.
export function score(set) {
  if (!set) return 0;
  if (set.unit === "sec" || !set.weight) return set.reps;
  return set.weight * (1 + set.reps / 30);
}

// Past sessions with this exercise, newest first, excluding one workout.
export function exerciseHistory(data, name, excludeId) {
  const out = [];
  for (const w of sortedWorkouts(data)) {
    if (w.id === excludeId) continue;
    const sets = (w.sets || []).filter((s) => s.exercise === name);
    if (sets.length) out.push({ id: w.id, date: w.date, template: w.template, sets });
  }
  return out;
}

export function bestSet(history) {
  let best = null;
  for (const h of history) for (const s of h.sets) if (!best || score(s) > score(best)) best = s;
  return best;
}

// Weights are stored in lb; these show them in the account's unit (units.js).
const U = () => window.compoundUnits;
export function unitLabel() { return U() ? U().label() : "lb"; }
export function isKg() { return !!(U() && U().isKg()); }
export function showWeight(lb) { return U() ? U().show(lb) : Math.round(lb * 100) / 100; }
export function toLb(v) { return U() ? U().toLb(v) : v; }
export function fmtWeight(n) {
  return String(showWeight(n));
}

// Reps first, the way you'd say it: "12 × 25 lb", "16 reps", "60s".
export function fmtSet(s) {
  if (s.unit === "sec") return s.reps + "s";
  if (!s.weight) return s.reps + " reps";
  return s.reps + " × " + fmtWeight(s.weight) + " " + unitLabel();
}

// A whole session's sets for one exercise, compacted:
//   4 identical sets      -> "4 sets of 12 × 25 lb"
//   same weight, reps drop -> "12, 10, 8 × 25 lb"
//   weight changes        -> runs joined with " · ", e.g. "2 sets of 12 × 25 lb · 8, 6 × 30 lb"
export function fmtSets(sets) {
  const runs = [];
  for (const s of sets || []) {
    const key = s.unit === "sec" ? "sec" : s.weight ? "w" + fmtWeight(s.weight) : "bw";
    const run = runs[runs.length - 1];
    if (run && run.key === key) run.sets.push(s); else runs.push({ key, sets: [s] });
  }
  return runs.map(({ key, sets: rs }) => {
    const reps = rs.map((s) => s.reps);
    const same = reps.every((r) => r === reps[0]);
    const times = same && rs.length > 1 ? rs.length + " sets of " : "";
    const list = same ? String(reps[0]) : reps.join(", ");
    if (key === "sec") return same ? times + reps[0] + "s" : reps.map((r) => r + "s").join(", ");
    if (key === "bw") return times + list + " reps";
    return times + list + " × " + fmtWeight(rs[0].weight) + " " + unitLabel();
  }).join(" · ");
}

export function fmtDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(s).padStart(2, "0");
}

export function weekStart(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  const day = (date.getDay() + 6) % 7; // Monday first
  date.setDate(date.getDate() - day);
  return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
}

// Per-device preferences (rest time etc.)
export function pref(key, fallback) {
  try { const v = localStorage.getItem("compound:" + key); return v == null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
}
export function setPref(key, value) {
  try { localStorage.setItem("compound:" + key, JSON.stringify(value)); } catch (e) {}
}

// "today", "yesterday", "6 days ago", then "Nov 3" after two weeks.
export function agoDate(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  const [ty, tm, td] = todayIso().split("-").map(Number);
  const days = Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(y, m - 1, d)) / 86400000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return days + " days ago";
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// Default rest and weight step live in the log's settings (Settings > Training),
// so they follow the account. Older devices kept them per device; that value
// is used until one is set in Settings.
export function restDefault(data) {
  const v = data && data.settings && data.settings.restSec;
  return typeof v === "number" ? v : pref("restSec", 90);
}
// kg has its own step (weightStepKg) so switching units keeps each one.
export const STEPS_LB = [1, 2.5, 5, 10];
export const STEPS_KG = [1, 1.25, 2.5, 5];
export function weightStep(data) {
  const st = (data && data.settings) || {};
  if (isKg()) return typeof st.weightStepKg === "number" && st.weightStepKg > 0 ? st.weightStepKg : 2.5;
  const v = st.weightStep;
  return typeof v === "number" && v > 0 ? v : pref("weightStep", 5);
}

// Rest between sets for one exercise: its own setting, else the default.
export function restFor(data, name) {
  const r = exerciseInfo(data, name).rest;
  return typeof r === "number" ? r : restDefault(data);
}

// Tidy a typed exercise name: trim and collapse spaces.
export function cleanName(name) {
  return String(name || "").trim().replace(/\s+/g, " ");
}

// How many past workouts and templates use an exercise (for the rename note).
export function exerciseUsage(data, name) {
  const workouts = Object.values(data.workouts || {}).filter((w) => (w.sets || []).some((s) => s.exercise === name)).length;
  const templates = (data.templates || []).filter((t) => (t.exercises || []).includes(name)).map((t) => t.name);
  return { workouts, templates };
}

// Rename an exercise everywhere it's referenced by name: the exercise list,
// every logged set, workout order and done lists, templates, and the Fitbod
// import map. Call inside write().
export function renameExercise(d, from, to) {
  if (!from || !to || from === to) return;
  for (const e of d.exercises || []) if (e.name === from) e.name = to;
  for (const w of Object.values(d.workouts || {})) {
    for (const s of w.sets || []) if (s.exercise === from) s.exercise = to;
    if (Array.isArray(w.order)) w.order = w.order.map((n) => (n === from ? to : n));
    if (Array.isArray(w.done)) w.done = w.done.map((n) => (n === from ? to : n));
  }
  for (const t of d.templates || []) if (Array.isArray(t.exercises)) t.exercises = t.exercises.map((n) => (n === from ? to : n));
  if (d.fitbodMap && typeof d.fitbodMap === "object") {
    for (const k of Object.keys(d.fitbodMap)) if (d.fitbodMap[k] === from) d.fitbodMap[k] = to;
  }
}

export function fmtRest(secs) {
  if (!secs) return "Off";
  if (secs < 60) return secs + "s";
  return Math.floor(secs / 60) + ":" + String(secs % 60).padStart(2, "0");
}
