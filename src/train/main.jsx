/** @jsx h */
// Compound Train screen: fast set logging for the gym.
import { h, render, Fragment } from "preact";
import { useState, useEffect, useRef, useMemo } from "preact/hooks";
import {
  MUSCLES, read, write, uid, todayIso, niceDate, sortedWorkouts, openWorkout, exerciseInfo, isTimed,
  workoutExercises, templateName, score, exerciseHistory, bestSet, fmtWeight, fmtSet, fmtSets, fmtDuration,
  weekStart, agoDate, restFor, fmtRest, weightStep, unitLabel, isKg, showWeight, toLb,
} from "./data.js";

// A weight field shown in the account's unit (lb or kg) but stored in lb.
// While the shown number still matches the stored set it came from, that
// exact lb value is kept, so a kg rounding never changes old weights.
function useWeight(initialLb) {
  const [src, setSrc] = useState(initialLb || 0);
  const [shown, setShown] = useState(showWeight(initialLb || 0));
  const fromLb = (lb) => { setSrc(lb || 0); setShown(showWeight(lb || 0)); };
  const lb = () => {
    const n = Math.max(0, Number(shown) || 0);
    return n === showWeight(src) ? src : toLb(n);
  };
  return [shown, setShown, fromLb, lb];
}

const REST_CHOICES = [20, 30, 45, 60, 90, 120, 150, 180];

// ---------- small pieces ----------

function useData() {
  const [, setTick] = useState(0);
  const refresh = () => setTick((t) => t + 1);
  return [read(), refresh];
}

function useNow(active) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

let changedSinceLoad = false;
function save(mutate) {
  changedSinceLoad = true;
  write(mutate);
}

// While any sheet is open, the app's floating tab bar steps aside so it
// can't cover the sheet's buttons.
let openSheets = 0;
function useSheetOpen() {
  useEffect(() => {
    openSheets++;
    document.documentElement.classList.add("ct-sheet-open");
    realign();
    return () => {
      openSheets = Math.max(0, openSheets - 1);
      if (!openSheets) document.documentElement.classList.remove("ct-sheet-open");
    };
  }, []);
}

function Sheet({ title, onClose, children, tall }) {
  useSheetOpen();
  return (
    <div class={"ct-sheet-wrap" + (tall ? " ct-sheet-tall" : "")} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="ct-sheet" role="dialog" aria-label={title}>
        <div class="ct-sheet-head">
          <span>{title}</span>
          <button class="ct-icon" onClick={onClose} aria-label="Close">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

// iPhone haptic test: Safari has no vibrate API, but flipping a real
// <input type="checkbox" switch> with a finger gives a system tick. An
// invisible switch sits on top of the button and catches the tap.
// Same trick, simpler shape: the switch sits inside the button (see haptics.js).
// The tap's click bubbles from the switch to the button's own onClick.
function Tick() {
  return <input type="checkbox" switch class="cx-tick" tabIndex={-1} aria-hidden="true" />;
}

function StepButton({ onPress, label, haptic, children }) {
  if (haptic === "inside") return <button class="ct-step cx-tick-host" onClick={onPress} aria-label={label}>{children}<Tick /></button>;
  if (!haptic) return <button class="ct-step" onClick={onPress} aria-label={label}>{children}</button>;
  return (
    <span class="ct-step-wrap">
      <button class="ct-step" tabIndex={-1} aria-hidden="true">{children}</button>
      <input type="checkbox" switch class="ct-haptic" aria-label={label} onClick={onPress} />
    </span>
  );
}

function Stepper({ value, onChange, step, label, suffix, haptic, snap }) {
  const v = Number(value) || 0;
  // snap (kg): a converted weight off the step grid (20.4) moves onto it.
  const r2 = (n) => Math.round(n * 100) / 100;
  const down = () => snap ? r2(Math.ceil(v / step - 1e-6) * step - step) : r2(v - step);
  const up = () => snap ? r2(Math.floor(v / step + 1e-6) * step + step) : r2(v + step);
  return (
    <div class="ct-stepper">
      <StepButton haptic={haptic} label={"Less " + label} onPress={() => onChange(Math.max(0, down()))}>−</StepButton>
      <label class="ct-step-field">
        <input
          type="number"
          inputMode="decimal"
          value={value}
          aria-label={label}
          onFocus={(e) => e.target.select()}
          onInput={(e) => onChange(e.target.value === "" ? "" : Number(e.target.value))}
        />
        <span>{suffix}</span>
      </label>
      <StepButton haptic={haptic} label={"More " + label} onPress={() => onChange(up())}>+</StepButton>
    </div>
  );
}

// ---------- rest timer ----------

let audioCtx = null;
function beep() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.frequency.value = 880; g.gain.value = 0.15;
    o.connect(g); g.connect(audioCtx.destination);
    o.start(); o.stop(audioCtx.currentTime + 0.25);
  } catch (e) {}
  try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch (e) {}
}
function primeAudio() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
  } catch (e) {}
}

function RestTimer({ rest, setRest }) {
  const now = useNow(!!rest);
  const fired = useRef(null);
  if (!rest) return null;
  const left = Math.ceil((rest.until - now) / 1000);
  if (left <= 0 && fired.current !== rest.until) { fired.current = rest.until; beep(); }
  const done = left <= 0;
  const pct = Math.max(0, Math.min(1, left / rest.total));
  return (
    <div class={"ct-rest" + (done ? " ct-rest-done" : "")}>
      <div class="ct-rest-bar" style={{ width: pct * 100 + "%" }} />
      <span class="ct-rest-label">{done ? "Rest over" : "Rest " + fmtDuration(left * 1000)}</span>
      <div class="ct-rest-btns">
        {!done && <button class="cx-tick-host" onClick={() => setRest({ ...rest, until: rest.until - 15000 })}>−15<Tick /></button>}
        {!done && <button class="cx-tick-host" onClick={() => setRest({ ...rest, until: rest.until + 15000, total: rest.total + 15 })}>+15<Tick /></button>}
        <button class="cx-tick-host" onClick={() => setRest(null)}>{done ? "OK" : "Skip"}<Tick /></button>
      </div>
    </div>
  );
}

// ---------- exercise card in a session ----------

let wakeLock = null;
function keepAwake(on) {
  try {
    if (on && navigator.wakeLock && !wakeLock) navigator.wakeLock.request("screen").then((l) => { wakeLock = l; }).catch(() => {});
    if (!on && wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  } catch (e) {}
}

// Big countdown for a hold. Beeps at the target, then keeps counting;
// Stop logs the time actually held.
function HoldTimer({ hold, setNumber, onStop, onCancel }) {
  const now = useNow(true);
  const fired = useRef(false);
  const held = Math.max(0, Math.floor((now - hold.start) / 1000));
  const left = hold.target - held;
  if (left <= 0 && !fired.current) { fired.current = true; beep(); }
  const pct = Math.min(1, held / Math.max(1, hold.target));
  return (
    <div class={"ct-hold" + (left <= 0 ? " ct-hold-over" : "")} role="timer">
      <small>Set {setNumber} · target {hold.target}s</small>
      <b>{left > 0 ? fmtDuration(left * 1000) : "+" + fmtDuration(-left * 1000)}</b>
      <div class="ct-hold-bar"><i style={{ width: pct * 100 + "%" }} /></div>
      <div class="ct-hold-btns">
        <button onClick={onCancel}>Cancel</button>
        <button class="ct-hold-stop cx-tick-host" onClick={() => onStop(Math.max(1, held))}>■ Stop and log {held}s<Tick /></button>
      </div>
    </div>
  );
}

function ExerciseCard({ data, workout, name, index, count, onLogged, onMenu, onSwap, onHistory, live, done, onDoneToggle }) {
  const timed = isTimed(data, name);
  const info = exerciseInfo(data, name);
  const sets = (workout.sets || []).filter((s) => s.exercise === name);
  const history = useMemo(() => exerciseHistory(data, name, workout.id), [data, name, workout.id]);
  const last = history[0];
  const best = bestSet(history);

  // Prefill: the set just done in this session (so a bump in weight or reps
  // carries forward), else the same set number last time, else last time's last set.
  const suggestion = sets[sets.length - 1] || (last && (last.sets[sets.length] || last.sets[last.sets.length - 1])) || null;
  const [weight, setWeight, setWeightLb, weightLb] = useWeight(suggestion ? suggestion.weight : 0);
  const [reps, setReps] = useState(suggestion ? suggestion.reps : timed ? 30 : 10);
  const [editing, setEditing] = useState(null);
  const [hold, setHold] = useState(null);
  const [restOpen, setRestOpen] = useState(false);
  const rest = restFor(data, name);
  const setRest = (secs) => { save((d) => { const e = d.exercises.find((x) => x.name === name); if (e) e.rest = secs; }); setRestOpen(false); };
  useEffect(() => () => keepAwake(false), []);
  const lastCount = useRef(sets.length);
  useEffect(() => {
    if (sets.length !== lastCount.current) {
      lastCount.current = sets.length;
      const next = sets[sets.length - 1] || (last && last.sets[sets.length]);
      if (next) { setWeightLb(next.weight); setReps(next.reps); }
    }
  }, [sets.length]);

  const log = () => logReps(reps);
  const startHold = () => { primeAudio(); keepAwake(true); setHold({ start: Date.now(), target: Math.max(5, Math.round(Number(reps) || 30)) }); };
  const stopHold = (secs) => { keepAwake(false); setHold(null); if (secs !== null) logReps(secs); };
  const logReps = (value) => {
    const r = Math.round(Number(value) || 0);
    if (r <= 0) return;
    primeAudio();
    const set = { id: uid(), exercise: name, reps: r, weight: timed ? 0 : weightLb(), unit: timed ? "sec" : "reps" , at: Date.now() };
    const isPr = history.length > 0 && score(set) > Math.max(score(best), ...sets.map(score));
    save((d) => { d.workouts[workout.id].sets = [...(d.workouts[workout.id].sets || []), set]; });
    onLogged(set, isPr);
  };

  const prIds = useMemo(() => {
    let bar = score(best);
    const ids = new Set();
    if (!history.length) return ids;
    for (const s of sets) if (score(s) > bar) { ids.add(s.id); bar = score(s); }
    return ids;
  }, [sets, best, history.length]);

  if (done && sets.length && !hold) {
    return (
      <button class="ct-done-row" onClick={onDoneToggle} aria-label={name + " done. Tap to open again."}>
        <i class="ct-ck">✓</i><span>{name}</span><em>{fmtSets(sets)}</em>
      </button>
    );
  }

  return (
    <section class={"ct-card" + (sets.length ? " ct-card-active" : "")}>
      <header class="ct-card-head">
        <button class="ct-card-title" onClick={onHistory}>
          <span>{name}</span>
        </button>
        <div class="ct-head-tiles">
          <button class={"ct-rest-chip" + (restOpen ? " on" : "")} onClick={() => setRestOpen(!restOpen)} aria-expanded={restOpen} aria-label={"Rest for " + name + ": " + fmtRest(rest) + ". Change"}>{fmtRest(rest)}</button>
          <button class="ct-head-icon" onClick={onSwap} aria-label={"Swap " + name + " for another exercise"}><svg class="ct-swap-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6.5h11v3H3z M13 2.5l7 5.5-7 5.5z M21 14.5H10v3h11z M11 10.5l-7 5.5 7 5.5z" fill="currentColor" /></svg></button>
          <button class="ct-head-icon" onClick={onMenu} aria-label={"Options for " + name}>⋯</button>
        </div>
      </header>
      {last ? (
        <div class="ct-target" role="button" tabIndex={0} aria-label={"Last time and best for " + name + ". Open history"}
          onClick={onHistory} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onHistory(); } }}>
          <div class="ct-target-main">
            <div class="ct-target-label">Last time · {agoDate(last.date)}</div>
            <div class="ct-target-value">{fmtSets(last.sets)}</div>
          </div>
          {best && history.length > 1 && (
            <div class="ct-target-best">
              <div class="ct-target-label">Best</div>
              <div class="ct-target-best-value">{fmtSet(best).replace(/ (lb|kg)$/, "")}</div>
            </div>
          )}
        </div>
      ) : (
        <div class="ct-target-label ct-first">First time</div>
      )}
      {restOpen && (
        <div class="ct-rest-row" role="group" aria-label={"Rest for " + name}>
          {REST_CHOICES.map((s) => <button key={s} class={rest === s ? "on" : ""} onClick={() => setRest(s)}>{fmtRest(s)}</button>)}
        </div>
      )}
      {sets.length > 0 && (
        <ol class="ct-sets">
          {sets.map((s, i) => (
            <li key={s.id}>
              <button class="ct-set" onClick={() => setEditing(s)} aria-label={"Set " + (i + 1) + ": " + (s.unit === "sec" ? s.reps + " sec" : fmtSet(s)) + ". Edit or delete"}>
                <span class="ct-set-n">{i + 1}</span>
                <span>{s.unit === "sec" ? s.reps + " sec" : fmtSet(s)}</span>
                {prIds.has(s.id) && <span class="ct-pr">PR</span>}
                <span class="ct-set-go" aria-hidden="true">›</span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {live !== false && hold && <HoldTimer hold={hold} setNumber={sets.length + 1} onStop={stopHold} onCancel={() => stopHold(null)} />}
      {live !== false && !hold && (
        <div class="ct-entry">
          {!timed && <Stepper haptic label="weight" suffix={unitLabel()} value={weight} onChange={setWeight} step={weightStep(data)} snap={isKg()} />}
          <Stepper haptic="inside" label={timed ? "seconds" : "reps"} suffix={timed ? "sec" : "reps"} value={reps} onChange={setReps} step={timed ? 5 : 1} />
          {timed && <button class="ct-hold-go cx-tick-host" onClick={startHold} aria-label={"Start a " + reps + " second hold"}>▶<Tick /></button>}
          <button class="ct-log cx-tick-host" onClick={log} aria-label={"Log set " + (sets.length + 1) + " of " + name}><Tick /><svg class="ct-log-ck" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12.5l5 5L20 6.5" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="square" stroke-linejoin="miter" /></svg></button>
        </div>
      )}
      {!hold && sets.length > 0 && onDoneToggle && (
        <button class="ct-finish-ex cx-tick-host" onClick={onDoneToggle} aria-label={"Done with " + name + " (collapse)"}>Done<Tick /></button>
      )}
      {editing && (
        <EditSet set={editing} timed={timed} onClose={() => setEditing(null)} workoutId={workout.id} />
      )}
    </section>
  );
}

function EditSet({ set, timed, workoutId, onClose }) {
  const [weight, setWeight, , weightLb] = useWeight(set.weight);
  const [reps, setReps] = useState(set.reps);
  const apply = (fn) => { save((d) => { const w = d.workouts[workoutId]; w.sets = fn(w.sets || []); }); onClose(); };
  return (
    <Sheet title={"Edit set · " + set.exercise} onClose={onClose}>
      <div class="ct-sheet-body">
        {!timed && <Stepper label="weight" suffix={unitLabel()} value={weight} onChange={setWeight} step={weightStep(read())} snap={isKg()} />}
        <Stepper label={timed ? "seconds" : "reps"} suffix={timed ? "sec" : "reps"} value={reps} onChange={setReps} step={timed ? 5 : 1} />
        <div class="ct-row">
          <button class="ct-btn ct-danger" onClick={() => apply((sets) => sets.filter((s) => s.id !== set.id))}>Delete set</button>
          <button class="ct-btn ct-primary" onClick={() => apply((sets) => sets.map((s) => s.id === set.id ? { ...s, weight: timed ? 0 : weightLb(), reps: Math.max(1, Math.round(Number(reps) || 0)) } : s))}>Save</button>
        </div>
      </div>
    </Sheet>
  );
}

// Change a finished workout's length (whole workout, in minutes).
function EditLength({ data, workout, onClose }) {
  const cur = workout.start && workout.end ? Math.round((workout.end - workout.start) / 60000) : 0;
  const [mins, setMins] = useState(cur > 0 ? cur : 60);
  const saveLength = () => {
    const m = Math.max(1, Math.round(Number(mins) || 0));
    save((d) => {
      const w = d.workouts[workout.id];
      if (!w.start) {
        // No start recorded: anchor at the end if there is one, else at noon that day.
        const [y, mo, da] = w.date.split("-").map(Number);
        w.start = w.end ? w.end - m * 60000 : new Date(y, mo - 1, da, 12).getTime();
      }
      w.end = w.start + m * 60000;
    });
    onClose();
  };
  return (
    <Sheet title={"Workout length · " + templateName(data, workout.template) + ", " + niceDate(workout.date, { month: "short", day: "numeric" })} onClose={onClose}>
      <div class="ct-sheet-body">
        <Stepper label="minutes" suffix="min" value={mins} onChange={setMins} step={5} />
        <div class="ct-row">
          <button class="ct-btn" onClick={onClose}>Cancel</button>
          <button class="ct-btn ct-primary" onClick={saveLength}>Save</button>
        </div>
      </div>
    </Sheet>
  );
}

// ---------- pick / create exercise ----------

function ExercisePicker({ data, title, exclude, prefer, onPick, onClose }) {
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(false);
  const [muscle, setMuscle] = useState("");
  const [timed, setTimed] = useState(false);
  const all = (data.exercises || []).filter((e) => !(exclude || []).includes(e.name));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const list = all.filter((e) => words.every((w) => e.name.toLowerCase().includes(w)))
    // When swapping, exercises for the same muscle come first.
    .sort((a, b) => (prefer ? (b.muscle === prefer) - (a.muscle === prefer) : 0) || a.name.localeCompare(b.name));
  // With no search, group by muscle (the swapped exercise's muscle first).
  const order = [...(prefer ? [prefer] : []), ...MUSCLES.filter((m) => m !== prefer)];
  const groups = [...order, "Other"].map((m) => ({
    muscle: m,
    items: list.filter((e) => (m === "Other" ? !order.includes(e.muscle) : e.muscle === m)),
  })).filter((g) => g.items.length);
  const exact = all.some((e) => e.name.toLowerCase() === q.trim().toLowerCase());
  const create = () => {
    const name = q.trim().replace(/\s+/g, " ").replace(/\b([a-z])/g, (m) => m.toUpperCase());
    if (!name) return;
    save((d) => {
      if (!d.exercises.some((e) => e.name.toLowerCase() === name.toLowerCase())) {
        d.exercises.push({ name, muscle: muscle || null, secondary: null, ...(timed ? { timed: true } : {}) });
      }
    });
    onPick(name);
  };
  return (
    <Sheet title={title} onClose={onClose} tall>
      <div class="ct-sheet-body">
        <input class="ct-search" placeholder="Search or type a new name" value={q} onInput={(e) => setQ(e.target.value)} autoFocus />
        {!creating && (
          <ul class="ct-list">
            {words.length ? list.map((e) => (
              <li key={e.name}><button onClick={() => onPick(e.name)}><span>{e.name}</span>{e.muscle && <span class="ct-tag">{e.muscle}</span>}</button></li>
            )) : groups.map((g) => (
              <Fragment key={g.muscle}>
                <li class="ct-group">{g.muscle}</li>
                {g.items.map((e) => <li key={e.name}><button onClick={() => onPick(e.name)}><span>{e.name}</span></button></li>)}
              </Fragment>
            ))}
            {q.trim() && !exact && (
              <li><button class="ct-create" onClick={() => setCreating(true)}>+ Create “{q.trim()}”</button></li>
            )}
            {!list.length && !q.trim() && <li class="ct-dim">No exercises yet. Type a name to create one.</li>}
          </ul>
        )}
        {creating && (
          <div class="ct-create-form">
            <label>Main muscle
              <select value={muscle} onChange={(e) => setMuscle(e.target.value)}>
                <option value="">—</option>
                {MUSCLES.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </label>
            <label class="ct-check"><input type="checkbox" checked={timed} onChange={(e) => setTimed(e.target.checked)} /> Timed hold (log seconds)</label>
            <button class="ct-btn ct-primary" onClick={create}>Create and add</button>
          </div>
        )}
      </div>
    </Sheet>
  );
}

// ---------- history for one exercise ----------

function ExerciseHistory({ data, name, onClose }) {
  const history = exerciseHistory(data, name, null);
  const best = bestSet(history);
  const points = history.slice(0, 20).reverse().map((h) => Math.max(...h.sets.map(score)));
  const info = exerciseInfo(data, name);
  const setMuscle = (m) => save((d) => { const e = d.exercises.find((x) => x.name === name); if (e) e.muscle = m || null; });
  return (
    <Sheet title={name} onClose={onClose}>
      <div class="ct-sheet-body">
        <div class="ct-stats">
          <div><b>{history.length}</b><span>sessions</span></div>
          <div><b>{best ? fmtSet(best) : "—"}</b><span>best set</span></div>
          <label><span>muscle</span>
            <select value={info.muscle || ""} onChange={(e) => setMuscle(e.target.value)}>
              <option value="">—</option>
              {MUSCLES.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
        </div>
        {points.length > 1 && <Spark points={points} />}
        <ul class="ct-hist">
          {history.map((hh) => (
            <li key={hh.id}><span class="ct-hist-date">{niceDate(hh.date)}</span><span>{fmtSets(hh.sets)}</span></li>
          ))}
          {!history.length && <li class="ct-dim">No sets logged yet.</li>}
        </ul>
      </div>
    </Sheet>
  );
}

function Spark({ points }) {
  const w = 300, hgt = 60, min = Math.min(...points), max = Math.max(...points), span = max - min || 1;
  const xy = points.map((p, i) => [(i / (points.length - 1)) * (w - 8) + 4, hgt - 6 - ((p - min) / span) * (hgt - 12)]);
  return (
    <svg class="ct-spark" viewBox={`0 0 ${w} ${hgt}`} role="img" aria-label="Best set per session, oldest to newest">
      <polyline points={xy.map((p) => p.join(",")).join(" ")} fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
      {xy.map((p, i) => <circle key={i} cx={p[0]} cy={p[1]} r={i === xy.length - 1 ? 3.5 : 2} fill="currentColor" />)}
    </svg>
  );
}

// ---------- a session (live or past) ----------

function Session({ data, workout, onDone }) {
  const live = !workout.closed;
  const now = useNow(live && !workout.end);
  const [rest, setRest] = useState(null);
  const [menu, setMenu] = useState(null);
  const [picker, setPicker] = useState(null); // { mode: "add" } | { mode: "swap", name }
  const [historyFor, setHistoryFor] = useState(null);
  const [toast, setToast] = useState(null);
  const [confirmFinish, setConfirmFinish] = useState(false);
  const names = workoutExercises(data, workout);

  const toggleDone = (n) => {
    const marking = !(workout.done || []).includes(n);
    // Done after the last set: no rest needed, so drop that exercise's rest timer.
    if (marking) setRest((r) => (r && r.exercise === n ? null : r));
    save((d) => {
      const w = d.workouts[workout.id];
      const list = w.done || [];
      w.done = list.includes(n) ? list.filter((x) => x !== n) : [...list, n];
    });
  };
  const setOrder = (fn) => save((d) => { const w = d.workouts[workout.id]; w.order = fn(workoutExercises(d, w)); });

  const notStarted = live && !workout.start;
  const startClock = () => save((d) => { const w = d.workouts[workout.id]; if (!w.start) w.start = Date.now(); });
  const discard = () => { save((d) => { delete d.workouts[workout.id]; }); onDone(null); };

  const onLogged = (set, isPr) => {
    if (!workout.start) startClock();
    const secs = restFor(read(), set.exercise);
    if (live && secs > 0) setRest({ until: Date.now() + secs * 1000, total: secs, exercise: set.exercise });
    if (isPr) flash("New best for " + set.exercise);
  };
  const flash = (msg) => { setToast(msg); setTimeout(() => setToast((t) => (t === msg ? null : t)), 2500); };

  const finish = () => {
    save((d) => { const w = d.workouts[workout.id]; w.end = w.end || Date.now(); w.closed = true; });
    onDone({ summary: workout.id });
  };

  const elapsed = workout.start ? (workout.end || now) - workout.start : 0;
  const sets = workout.sets || [];

  return (
    <div class="ct-session">
      <div class="ct-session-head">
        <button class="ct-back" onClick={() => onDone(null)} aria-label="Back">‹</button>
        <div class="ct-session-title">
          <b>{templateName(data, workout.template)}</b>
          <span class={notStarted ? "ct-setup" : ""}>{notStarted ? "Set up, then tap Start" : live ? fmtDuration(elapsed) : niceDate(workout.date)}{notStarted ? "" : " · " + sets.length + " set" + (sets.length === 1 ? "" : "s")}</span>
        </div>
        {notStarted && !sets.length && <button class="ct-btn ct-quiet" onClick={discard}>Discard</button>}
        {notStarted ? <button class="ct-btn ct-go cx-tick-host" onClick={startClock}><svg class="ct-go-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3l16 9-16 9z" fill="currentColor" /></svg>Start<Tick /></button>
          : live ? <button class="ct-btn ct-primary ct-finish-top" onClick={() => setConfirmFinish(true)}>Finish</button>
          : <button class="ct-btn" onClick={() => setMenu({ session: true })}>⋯</button>}
      </div>

      <div class="ct-cards">
        {names.map((n, i) => (
          <ExerciseCard key={workout.id + n} data={data} workout={workout} name={n} index={i} count={names.length}
            onLogged={onLogged} onMenu={() => setMenu({ name: n, index: i })} onSwap={() => setPicker({ mode: "swap", name: n })} onHistory={() => setHistoryFor(n)} live
            done={(workout.done || []).includes(n)} onDoneToggle={live ? () => toggleDone(n) : null} />
        ))}
        <button class="ct-add" onClick={() => setPicker({ mode: "add" })}><span class="ct-add-plus" aria-hidden="true">+</span> Add exercise</button>
      </div>

      <RestTimer rest={rest} setRest={setRest} />
      {toast && <div class="ct-toast" role="status">{toast}</div>}

      {menu && menu.name && (
        <Sheet title={menu.name} onClose={() => setMenu(null)}>
          <div class="ct-menu">
            <button onClick={() => { setHistoryFor(menu.name); setMenu(null); }}>History and muscle</button>
            <button disabled={menu.index === 0} onClick={() => { setOrder((l) => { const a = [...l]; const [x] = a.splice(menu.index, 1); a.splice(menu.index - 1, 0, x); return a; }); setMenu(null); }}>Move up</button>
            <button disabled={menu.index === names.length - 1} onClick={() => { setOrder((l) => { const a = [...l]; const [x] = a.splice(menu.index, 1); a.splice(menu.index + 1, 0, x); return a; }); setMenu(null); }}>Move down</button>
            <button onClick={() => { setPicker({ mode: "swap", name: menu.name }); setMenu(null); }}>Swap for another exercise</button>
            <button class="ct-danger-text" onClick={() => {
              const n = menu.name;
              save((d) => { const w = d.workouts[workout.id]; w.order = workoutExercises(d, w).filter((x) => x !== n); w.sets = (w.sets || []).filter((s) => s.exercise !== n); });
              setMenu(null);
            }}>Remove from this workout{sets.some((s) => s.exercise === menu.name) ? " (deletes its sets)" : ""}</button>
          </div>
        </Sheet>
      )}

      {menu && menu.session && (
        <Sheet title="This workout" onClose={() => setMenu(null)}>
          <div class="ct-menu">
            <button onClick={() => setMenu({ length: true })}>Change workout length</button>
            <button onClick={() => { save((d) => { d.workouts[workout.id].closed = false; d.workouts[workout.id].date = d.workouts[workout.id].date; }); setMenu(null); }}>Reopen for logging</button>
            <button class="ct-danger-text" onClick={() => { if (confirm("Delete this whole workout?")) { save((d) => { delete d.workouts[workout.id]; }); onDone(null); } }}>Delete workout</button>
          </div>
        </Sheet>
      )}

      {menu && menu.length && <EditLength data={data} workout={workout} onClose={() => setMenu(null)} />}

      {picker && (
        <ExercisePicker data={data} title={picker.mode === "swap" ? "Swap " + picker.name : "Add exercise"} exclude={names}
          prefer={picker.mode === "swap" ? exerciseInfo(data, picker.name).muscle : null}
          onClose={() => setPicker(null)}
          onPick={(name) => {
            if (picker.mode === "swap") {
              const old = picker.name;
              save((d) => {
                const w = d.workouts[workout.id];
                w.order = workoutExercises(d, w).map((x) => (x === old ? name : x));
              });
            } else {
              setOrder((l) => [...l, name]);
            }
            setPicker(null);
          }} />
      )}

      {historyFor && <ExerciseHistory data={read()} name={historyFor} onClose={() => setHistoryFor(null)} />}

      {confirmFinish && (
        <Sheet title="Finish workout?" onClose={() => setConfirmFinish(false)}>
          <div class="ct-sheet-body">
            <p class="ct-dim">{sets.length} sets in {fmtDuration(elapsed)}.{!sets.length && " Nothing logged, so this will just close it."}</p>
            <div class="ct-row">
              <button class="ct-btn" onClick={() => setConfirmFinish(false)}>Keep going</button>
              <button class="ct-btn ct-primary cx-tick-host" onClick={finish}>Finish<Tick /></button>
            </div>
          </div>
        </Sheet>
      )}
    </div>
  );
}

// ---------- summary after finishing ----------

function Summary({ data, id, onClose }) {
  const w = data.workouts[id];
  if (!w) return null;
  const names = workoutExercises(data, w).filter((n) => (w.sets || []).some((s) => s.exercise === n));
  const volume = (w.sets || []).reduce((t, s) => t + (s.unit === "sec" ? 0 : s.weight * s.reps), 0);
  const prs = names.filter((n) => {
    const hist = exerciseHistory(data, n, id);
    if (!hist.length) return false;
    const best = score(bestSet(hist));
    return (w.sets || []).some((s) => s.exercise === n && score(s) > best);
  });
  return (
    <div class="ct-summary">
      <h2>Done · {templateName(data, w.template)}</h2>
      <div class="ct-stats">
        <div><b>{(w.sets || []).length}</b><span>sets</span></div>
        <div><b>{w.start && w.end ? fmtDuration(w.end - w.start) : "—"}</b><span>time</span></div>
        <div><b>{Math.round(isKg() ? volume * 0.45359237 : volume).toLocaleString()}</b><span>{unitLabel()} moved</span></div>
      </div>
      {prs.length > 0 && <p class="ct-pr-line">New bests: {prs.join(", ")}</p>}
      <ul class="ct-hist">
        {names.map((n) => <li key={n}><span class="ct-hist-date">{n}</span><span>{fmtSets(w.sets.filter((s) => s.exercise === n))}</span></li>)}
      </ul>
      <button class="ct-btn ct-primary ct-wide" onClick={onClose}>Done</button>
    </div>
  );
}

// ---------- home ----------

function Home({ data, onOpen, onStart }) {
  const open = openWorkout(data);
  const all = sortedWorkouts(data).filter((w) => (w.sets || []).length || !w.closed);
  const wk = weekStart(todayIso());
  const thisWeek = all.filter((w) => w.date >= wk && (w.sets || []).length).length;
  const target = (data.settings && data.settings.sessionsPerWeek) || 4;
  const [showAll, setShowAll] = useState(false);

  return (
    <div class="ct-home">
      <h1 class="cx-title">Train</h1>
      {open ? (
        <button class="ct-resume" onClick={() => onOpen(open.id)}>
          <span>Resume {templateName(data, open.template)}</span>
          <span class="ct-dim">{open.start ? (open.sets || []).length + " sets so far" : "Not started yet"}</span>
        </button>
      ) : (
        <Fragment>
          <div class="ct-label">Start a workout</div>
          <div class="ct-templates">
            {(data.templates || []).map((t) => {
              const last = all.find((w) => w.template === t.id && (w.sets || []).length);
              return (
                <button key={t.id} class="ct-tpl" onClick={() => onStart(t.id)}>
                  <b>{t.name}</b>
                  <span>{last ? "Last " + niceDate(last.date, { month: "short", day: "numeric" }) : t.exercises.length + (t.exercises.length === 1 ? " exercise" : " exercises")}</span>
                </button>
              );
            })}
            <button class="ct-tpl ct-tpl-empty" onClick={() => onStart(null)}><b>Freestyle</b><span>Pick as you go</span></button>
          </div>
        </Fragment>
      )}

      <div class="ct-week">
        <span>This week</span>
        <div class="ct-dots">{Array.from({ length: Math.max(target, thisWeek) }, (_, i) => <i key={i} class={i < thisWeek ? "on" : ""} />)}</div>
        <span class="ct-dim">{thisWeek} of {target}</span>
      </div>

      <div class="ct-label">Recent workouts</div>
      <ul class="ct-recent">
        {all.filter((w) => w.closed).slice(0, showAll ? 200 : 8).map((w) => {
          const exNames = workoutExercises(data, w).filter((n) => (w.sets || []).some((s) => s.exercise === n));
          return (
            <li key={w.id}>
              <button onClick={() => onOpen(w.id)}>
                <span class="ct-recent-top"><b>{templateName(data, w.template)}</b><span class="ct-dim">{niceDate(w.date)}</span></span>
                <span class="ct-dim ct-recent-sub">{(w.sets || []).length} sets{w.start && w.end && w.end - w.start > 60000 ? " · " + Math.round((w.end - w.start) / 60000) + " min" : ""} · {exNames.slice(0, 3).join(", ")}{exNames.length > 3 ? "…" : ""}</span>
              </button>
            </li>
          );
        })}
        {!all.some((w) => w.closed) && <li class="ct-dim ct-empty">Finished workouts show up here.</li>}
      </ul>
      {!showAll && all.filter((w) => w.closed).length > 8 && <button class="ct-link ct-more" onClick={() => setShowAll(true)}>Show all</button>}

    </div>
  );
}

// ---------- root ----------

function Train() {
  const [data, refresh] = useData();
  const [view, setView] = useState(() => {
    const open = openWorkout(read());
    return open ? { session: open.id } : { home: true };
  });

  // Re-render whenever the shared log changes (our writes, or a sync from another device).
  useEffect(() => {
    const onChange = () => refresh();
    window.addEventListener("compound:changed", onChange);
    return () => window.removeEventListener("compound:changed", onChange);
  }, []);

  // Sessions left open on earlier days are treated as finished, ending at
  // the last logged set (sets carry their time from Dec 2026 on).
  useEffect(() => {
    const today = todayIso();
    const stale = sortedWorkouts(read()).filter((w) => !w.closed && w.date < today);
    if (stale.length) save((d) => { for (const s of stale) {
      const w = d.workouts[s.id];
      const lastSet = Math.max(0, ...(w.sets || []).map((x) => x.at || 0));
      w.closed = true;
      w.end = w.end || (w.start && lastSet > w.start ? lastSet : w.start) || null;
    } });
  }, []);

  const start = (templateId) => {
    const id = "w_" + todayIso() + "_" + uid();
    // Opens in setup: the clock starts when you tap Start (or log the first set).
    // A template opens with exactly the exercises, in the order, from the last
    // time you did it (swaps, adds and removals carry over).
    save((d) => {
      const prev = templateId && sortedWorkouts(d).find((w) => w.template === templateId && w.closed && (w.sets || []).length);
      d.workouts[id] = { date: todayIso(), template: templateId, start: null, end: null, closed: false, sets: [], ...(prev ? { order: workoutExercises(d, prev) } : {}) };
    });
    setView({ session: id });
  };

  if (view.summary) return <Summary data={data} id={view.summary} onClose={() => setView({ home: true })} />;
  if (view.session && data.workouts && data.workouts[view.session]) {
    return <Session data={data} workout={{ id: view.session, ...data.workouts[view.session] }} onDone={(next) => setView(next || { home: true })} />;
  }
  return <Home data={data} onOpen={(id) => setView({ session: id })} onStart={start} />;
}

// ---------- iPhone keyboard fixes ----------
// iOS 26 bug (WebKit 297779 / 300523, Apple FB19889436): after the keyboard
// closes, or sometimes after scrolling to the end of the page and back, iOS
// leaves its visible viewport out of line with the page. Every fixed element
// (tab bar, rest bar, sheets) is then drawn that far from where it really is:
// stranded mid-page, and sheets show up in the wrong place where taps miss.
// A 1px scroll and back makes iOS line things up again. We do that every time
// the keyboard closes, whether or not the numbers look wrong, and again (up
// to a few tries, then harder) whenever the viewport still looks out of line.
// Never while typing, because an open keyboard shrinks the viewport on purpose.

// Only fields that bring up a keyboard count as typing. The tap-tick switches
// on the steppers, ✓ and rest buttons are <input>s too: counting them made a
// switch that kept focus after a tap look like typing, which blocked the fix.
const NO_KEYBOARD = /^(checkbox|radio|button|submit|reset|range|color|file|image|hidden)$/;
const typing = () => {
  const a = document.activeElement;
  if (!a) return false;
  if (a.isContentEditable || a.tagName === "TEXTAREA" || a.tagName === "SELECT") return true;
  return a.tagName === "INPUT" && !NO_KEYBOARD.test(a.type);
};
// Sheets follow the part of the screen the keyboard leaves visible, so a
// search box or button never ends up behind the keyboard. Only while typing:
// otherwise a stale viewport from the bug above would squash or shift them.
function setSheetViewport() {
  const vv = window.visualViewport;
  const root = document.documentElement;
  if (vv && typing()) {
    root.style.setProperty("--ct-vvh", vv.height + "px");
    root.style.setProperty("--ct-vvtop", vv.offsetTop + "px");
  } else {
    root.style.removeProperty("--ct-vvh");
    root.style.removeProperty("--ct-vvtop");
  }
}
const viewportStuck = (vv) => Math.abs(vv.scale - 1) <= 0.01 && (vv.offsetTop > 0.5 || window.innerHeight - vv.height > 1);
// Home Screen app on older iOS: the whole window can stay as short as it was
// with the keyboard up. Track the tallest height seen at each width.
const tallest = {};
const standalone = window.matchMedia && window.matchMedia("(display-mode: standalone)");
const windowShort = () => {
  const w = window.innerWidth, h = window.innerHeight;
  tallest[w] = Math.max(tallest[w] || 0, h);
  return !!(standalone && standalone.matches) && h < tallest[w] - 4;
};
// Tries per occurrence. A new touch starts a new occurrence, so scrolling
// the page gives a stuck screen another go.
const MAX_TRIES = 3;
let tries = 0, wasTyping = false, settleTimer = 0, recheckTimer = 0;
// Make iOS lay the page out again: one layout with the page hidden, never
// painted, keeping scroll position and focus.
function relayout() {
  const x = window.scrollX, y = window.scrollY, f = document.activeElement;
  document.body.style.display = "none";
  void document.body.offsetHeight;
  document.body.style.display = "";
  window.scrollTo(x, y);
  if (f && f.focus && f !== document.body) f.focus({ preventScroll: true });
}
function nudge(hard) {
  if (hard) relayout();
  const step = window.scrollY > 0 ? -1 : 1;
  window.scrollBy(0, step);
  // A timer, not a frame: iOS may not paint while stuck.
  setTimeout(() => window.scrollBy(0, -step), 50);
  // Look again once things settle, even if iOS sends no event.
  clearTimeout(recheckTimer);
  recheckTimer = setTimeout(realign, 600);
}
function realign() {
  const vv = window.visualViewport;
  setSheetViewport();
  if (!vv) return;
  if (typing()) { wasTyping = true; return; }
  const short = windowShort();
  const stuck = short || viewportStuck(vv);
  if (wasTyping) {
    // The keyboard just closed: always line things up once.
    wasTyping = false;
    tries = 1;
    nudge(short);
    return;
  }
  if (!stuck) { tries = 0; return; }
  if (tries >= MAX_TRIES) return;
  // Later tries also make iOS lay the page out again.
  nudge(short || tries > 0);
  tries++;
}
function realignSoon() {
  setSheetViewport();
  clearTimeout(settleTimer);
  settleTimer = setTimeout(realign, 150);
}
function watchViewport() {
  const vv = window.visualViewport;
  const opts = { passive: true };
  [[window, "scroll"], [window, "resize"], [window, "pageshow"], [document, "focusin"], [document, "focusout"], [document, "visibilitychange"]]
    .forEach(([t, ev]) => t.addEventListener(ev, realignSoon, opts));
  // Leaving a text field means the keyboard is on its way down.
  document.addEventListener("focusout", (e) => {
    const t = e.target;
    if (t && (t.isContentEditable || /^(TEXTAREA|SELECT)$/.test(t.tagName) || (t.tagName === "INPUT" && !NO_KEYBOARD.test(t.type)))) wasTyping = true;
  }, opts);
  document.addEventListener("touchstart", () => { tries = 0; }, opts);
  if (vv) {
    vv.addEventListener("resize", realignSoon, opts);
    vv.addEventListener("scroll", realignSoon, opts);
  }
  realign();
}
watchViewport();

// ---------- mounting into the app's Train tab ----------

function mount() {
  const el = document.getElementById("compound-train");
  if (el && !el.dataset.mounted) {
    el.dataset.mounted = "1";
    render(<Train />, el);
  }
}

// When leaving Train after changes, reload so the Dashboard sees them.
let wasMounted = false;
const RELOAD_TAB = "compound:reopen-tab";
new MutationObserver(() => {
  const el = document.getElementById("compound-train");
  if (el) { wasMounted = true; mount(); return; }
  if (wasMounted) {
    wasMounted = false;
    if (changedSinceLoad) {
      const active = [...document.querySelectorAll("button")].find((b) => /border-amber-400/.test(b.className) && /^(Log|Dashboard)$/.test(b.textContent.trim()));
      try { sessionStorage.setItem(RELOAD_TAB, active ? active.textContent.trim() : "Log"); } catch (e) {}
      location.reload();
    }
  }
}).observe(document.documentElement, { childList: true, subtree: true });

// After such a reload, return to the tab the user picked.
(function reopenTab() {
  let tab = null;
  try { tab = sessionStorage.getItem(RELOAD_TAB); sessionStorage.removeItem(RELOAD_TAB); } catch (e) {}
  if (!tab) return;
  const tryClick = (n) => {
    const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim() === tab);
    if (b) b.click(); else if (n > 0) setTimeout(() => tryClick(n - 1), 100);
  };
  tryClick(50);
})();
