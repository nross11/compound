/** @jsx h */
// Onboarding for a brand-new account, shown once after the first sign-in
// (sync.js decides when). Three steps:
//   1. what to track  2. goals for those trackers  3. add to Home Screen
// Step 3 shows only in Safari or Chrome on iPhone, outside the Home Screen app. Goals are
// skipped when Weight is the only pick (it has no goal).
//
// window.__compoundOnboard({ demo }) renders it and resolves when it's done.
// With demo set (the ?onboarding preview link) nothing is saved.
import { h, render, Fragment } from "preact";
import { useState, useEffect } from "preact/hooks";

const TILES = [
  { id: "food", name: "Food", line: "Track calories, protein, or both" },
  { id: "training", name: "Training", line: "Log sets and chase new bests" },
  { id: "steps", name: "Steps", line: "Hit a daily step goal" },
  { id: "weight", name: "Weight", line: "Watch the weekly trend" },
  { id: "drinking", name: "Drinking", line: "Keep an eye on weekly drinks" },
];

// Same limits as the Settings steppers.
const LIMITS = { calTarget: [800, 6000], proMin: [0, 400], drinkMax: [0, 50], stepTarget: [1000, 40000], sessionsPerWeek: [1, 14] };

function digits(v) { return String(v == null ? "" : v).replace(/\D/g, "").slice(0, 5); }
function fmt(v) { return v === "" || v == null ? "" : Number(v).toLocaleString("en-US"); }
function clamp(key, v) { const [lo, hi] = LIMITS[key]; return Math.min(hi, Math.max(lo, Number(v))); }

// Which Home Screen steps to show: "safari", "chrome" (Chrome on iPhone),
// or null (any other browser, or already in the Home Screen app).
export function homeBrowser() {
  if (window.__obForceHome) return window.__obForceHome === "chrome" ? "chrome" : "safari";
  const ua = navigator.userAgent || "";
  if (!/iPhone|iPod/.test(ua)) return null;
  const standalone = navigator.standalone === true || (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches);
  if (standalone) return null;
  if (/CriOS/.test(ua)) return "chrome";
  if (/FxiOS|EdgiOS|OPiOS|GSA\/|DuckDuckGo|Brave/.test(ua)) return null;
  return "safari";
}

// ---------- icons ----------

const STROKE = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 1.8, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" };
export function Icon({ id }) {
  if (id === "food") return <svg {...STROKE}><path d="M12 7c-1.5-1.5-5-1.8-6.5.8C4 10.5 5 15 7 18c1.2 1.8 2.6 3 4 2.4.6-.3 1.4-.3 2 0 1.4.6 2.8-.6 4-2.4 2-3 3-7.5 1.5-10.2C17 5.2 13.5 5.5 12 7z" /><path d="M12 7c0-2 1-3.5 3-4" /></svg>;
  if (id === "training") return <svg {...STROKE}><path d="M6.5 6.5v11M17.5 6.5v11M3.5 9.5v5M20.5 9.5v5M6.5 12h11" /></svg>;
  if (id === "steps") return <svg {...STROKE}><path d="M8 3c-1.7 0-3 2-3 4.5S6 12 8 12s3-1.5 3-4.5S9.7 3 8 3z" /><path d="M6 15h4v1.5a2 2 0 0 1-4 0z" /><path d="M16 7c-1.7 0-3 2-3 4.5S14 16 16 16s3-1.5 3-4.5S17.7 7 16 7z" /><path d="M14 19h4v.2a2 2 0 0 1-4 0z" /></svg>;
  if (id === "weight") return <svg {...STROKE}><rect x="3.5" y="3.5" width="17" height="17" rx="4" /><path d="M8.5 9.5a5 5 0 0 1 7 0l-2.2 2.5h-2.6z" /></svg>;
  if (id === "drinking") return <svg {...STROKE}><path d="M8 3h8l-.5 5.5a3.5 3.5 0 0 1-7 0z" /><path d="M12 12v8M8.5 20h7" /></svg>;
  if (id === "dots") return <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg>;
  if (id === "menu") return <svg {...STROKE} stroke-width="2"><path d="M5 7h14M5 12h14M5 17h14" /></svg>;
  if (id === "share") return <svg {...STROKE}><path d="M12 3v12M8 7l4-4 4 4" /><path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1" /></svg>;
  if (id === "add") return <svg {...STROKE}><rect x="3.5" y="3.5" width="17" height="17" rx="4" /><path d="M12 8v8M8 12h8" /></svg>;
  return null;
}
const CHECK = <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>;

// ---------- pieces ----------

function Head({ step, total, title, sub }) {
  return (
    <Fragment>
      <p class="ob-eye">Step {step} of {total}</p>
      <h1 class="ob-title">{title}</h1>
      <p class="ob-sub">{sub}</p>
    </Fragment>
  );
}

function Typed({ label, value, unit, onChange, onBlur }) {
  return (
    <label class={"ob-box" + (value === "" ? " empty" : "")}>
      <input type="text" inputMode="numeric" autocomplete="off" aria-label={label} value={fmt(value)}
        onInput={(e) => onChange(digits(e.target.value))} onBlur={onBlur} />
      {unit ? <span>{unit}</span> : null}
    </label>
  );
}

function Stepper({ label, value, step, keyName, onChange }) {
  const [text, setText] = useState(null); // while typing
  const commit = () => {
    if (text !== null) onChange(text === "" ? value : clamp(keyName, text));
    setText(null);
  };
  return (
    <div class="ob-stepper">
      <button type="button" aria-label={"Less " + label} onClick={() => onChange(clamp(keyName, value - step))}>−</button>
      <input type="text" inputMode="numeric" autocomplete="off" aria-label={label}
        value={text !== null ? fmt(text) : fmt(value)}
        onFocus={(e) => { setText(""); e.target.select(); }}
        onInput={(e) => setText(digits(e.target.value))}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === "Enter") e.target.blur(); }} />
      <button type="button" aria-label={"More " + label} onClick={() => onChange(clamp(keyName, value + step))}>+</button>
    </div>
  );
}

export function Switch({ on, label, onChange }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} class={"ob-switch" + (on ? " on" : "")} onClick={() => onChange(!on)}>
      <span />
    </button>
  );
}

// ---------- screens ----------

function Trackers({ picks, setPicks, step, total, onNext }) {
  const any = TILES.some((t) => picks[t.id]);
  return (
    <div class="ob-screen">
      <Head step={step} total={total} title="What do you want to track?" sub="Pick as many as you like. You can change these any time in Settings." />
      <div class="ob-list">
        {TILES.map((t) => {
          const on = !!picks[t.id];
          return (
            <button type="button" class={"ob-tile" + (on ? " on" : "")} aria-pressed={on} key={t.id}
              onClick={() => setPicks(Object.assign({}, picks, { [t.id]: !on }))}>
              <span class="ob-tile-ic"><Icon id={t.id} /></span>
              <span class="ob-lb"><b>{t.name}</b><span>{t.line}</span></span>
              <span class="ob-check">{on ? CHECK : null}</span>
            </button>
          );
        })}
      </div>
      <div class="ob-foot">
        <button type="button" class="ob-next" disabled={!any} onClick={onNext}>Next</button>
      </div>
    </div>
  );
}

function Row({ lead, name, per, off, children }) {
  return (
    <div class={"ob-row" + (off ? " off" : "")}>
      <div class="ob-lead">{lead}</div>
      <div class="ob-lb"><b>{name}</b><span>{per}</span></div>
      {off ? null : children}
    </div>
  );
}

function Goals({ picks, g, setG, step, total, onNext }) {
  const set = (p) => setG(Object.assign({}, g, p));
  const blurClamp = (key) => () => { if (g[key] !== "") set({ [key]: String(clamp(key, g[key])) }); };
  const ready = (!picks.food || ((!g.calOn || g.calTarget !== "") && (!g.proOn || g.proMin !== "")))
    && (!picks.drinking || g.drinkMax !== "");
  return (
    <div class="ob-screen">
      <Head step={step} total={total} title="Set your goals" sub="You can change these any time in Settings." />
      <div class="ob-list">
        {picks.food && (
          <Row lead={<Switch on={g.calOn} label="Track calories" onChange={(v) => set({ calOn: v })} />} name="Calories" per="per day" off={!g.calOn}>
            <Typed label="Calories per day" value={g.calTarget} unit="cal" onChange={(v) => set({ calTarget: v })} onBlur={blurClamp("calTarget")} />
          </Row>
        )}
        {picks.food && (
          <Row lead={<Switch on={g.proOn} label="Track protein" onChange={(v) => set({ proOn: v })} />} name="Protein" per="per day, minimum" off={!g.proOn}>
            <Typed label="Protein per day, minimum" value={g.proMin} unit="g" onChange={(v) => set({ proMin: v })} onBlur={blurClamp("proMin")} />
          </Row>
        )}
        {picks.training && (
          <Row lead={<span class="ob-lead-ic"><Icon id="training" /></span>} name="Workouts" per="per week">
            <Stepper label="Workouts per week" keyName="sessionsPerWeek" value={g.sessionsPerWeek} step={1} onChange={(v) => set({ sessionsPerWeek: v })} />
          </Row>
        )}
        {picks.steps && (
          <Row lead={<span class="ob-lead-ic"><Icon id="steps" /></span>} name="Steps" per="per day">
            <Stepper label="Steps per day" keyName="stepTarget" value={g.stepTarget} step={1000} onChange={(v) => set({ stepTarget: v })} />
          </Row>
        )}
        {picks.drinking && (
          <Row lead={<span class="ob-lead-ic"><Icon id="drinking" /></span>} name="Drinks" per="per week, maximum">
            <Typed label="Drinks per week, maximum" value={g.drinkMax} onChange={(v) => set({ drinkMax: v })} onBlur={blurClamp("drinkMax")} />
          </Row>
        )}
      </div>
      <div class="ob-foot">
        <button type="button" class="ob-next" disabled={!ready} onClick={onNext}>Next</button>
      </div>
    </div>
  );
}

function HomeScreen({ browser, step, total, onDone }) {
  const chrome = browser === "chrome";
  return (
    <div class="ob-screen">
      <Head step={step} total={total} title="Add Compound to your Home Screen" sub="It opens full screen, like an app." />
      <ol class="ob-list ob-howto">
        <li class="ob-row">
          <div class="ob-lead ob-num">1</div>
          {chrome
            ? <div class="ob-how">Tap <span class="ob-inline"><Icon id="share" /></span> on the right of the address bar</div>
            : <div class="ob-how">Tap <span class="ob-inline"><Icon id="menu" /></span> on the left of the address bar, then <b>Share</b></div>}
          <span class="ob-chip"><Icon id={chrome ? "share" : "menu"} /></span>
        </li>
        <li class="ob-row">
          <div class="ob-lead ob-num">2</div>
          <div class="ob-how">Scroll down, tap <b>Add to Home Screen</b>, then <b>Add</b></div>
          <span class="ob-chip"><Icon id="add" /></span>
        </li>
      </ol>
      <div class="ob-foot">
        <button type="button" class="ob-skip" onClick={onDone}>Skip for now</button>
        <button type="button" class="ob-next" onClick={onDone}>Done</button>
      </div>
    </div>
  );
}

// ---------- the flow ----------

function settingsFrom(picks, g) {
  const food = !!picks.food && (g.calOn || g.proOn);
  const trackers = { food, training: !!picks.training, steps: !!picks.steps, weight: !!picks.weight, drinking: !!picks.drinking };
  const out = { trackers, goalsVersion: 2, onboarded: new Date().toISOString().slice(0, 10) };
  if (food) {
    if (!g.calOn) trackers.calories = false; else out.calTarget = Number(g.calTarget);
    if (!g.proOn) trackers.protein = false; else out.proMin = Number(g.proMin);
  }
  if (picks.training) out.sessionsPerWeek = g.sessionsPerWeek;
  if (picks.steps) out.stepTarget = g.stepTarget;
  if (picks.drinking) out.drinkMax = Number(g.drinkMax);
  return out;
}

function Onboarding({ demo, onFinish }) {
  const [screen, setScreenRaw] = useState("trackers");
  const [picks, setPicks] = useState({});
  const [g, setG] = useState({ calOn: true, proOn: true, calTarget: "", proMin: "", sessionsPerWeek: 4, stepTarget: 10000, drinkMax: "" });
  const home = homeBrowser();
  const onlyWeight = !!picks.weight && !TILES.some((t) => t.id !== "weight" && picks[t.id]);
  const total = 1 + (onlyWeight ? 0 : 1) + (home ? 1 : 0);

  // The browser's back gesture steps back through the screens.
  const setScreen = (s) => { try { history.pushState({ ob: s }, ""); } catch (e) {} setScreenRaw(s); window.scrollTo(0, 0); };
  useEffect(() => {
    const onPop = (e) => setScreenRaw((e.state && e.state.ob) || "trackers");
    try { history.replaceState({ ob: "trackers" }, ""); } catch (e) {}
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const save = () => {
    if (demo) return;
    const patch = settingsFrom(picks, g);
    window.compoundStore.write((d) => { d.settings = Object.assign({}, d.settings || {}, patch); });
    if (window.compoundStore.flush) Promise.resolve(window.compoundStore.flush()).catch(() => {});
  };
  const afterGoals = () => { save(); if (home) setScreen("home"); else onFinish(); };

  if (screen === "goals") return <Goals picks={picks} g={g} setG={setG} step={2} total={total} onNext={afterGoals} />;
  if (screen === "home") return <HomeScreen browser={home} step={total} total={total} onDone={onFinish} />;
  return <Trackers picks={picks} setPicks={setPicks} step={1} total={total} onNext={() => (onlyWeight ? afterGoals() : setScreen("goals"))} />;
}

window.__compoundOnboard = (opts) => new Promise((resolve) => {
  const host = document.createElement("div");
  host.id = "compound-onboard";
  // inside #root, where the sign-in screen was, so it starts at the top
  (document.getElementById("root") || document.body).appendChild(host);
  const finish = () => {
    render(null, host);
    host.remove();
    try { history.replaceState(null, ""); } catch (e) {}
    window.scrollTo(0, 0);
    resolve();
  };
  render(<Onboarding demo={!!(opts && opts.demo)} onFinish={finish} />, host);
});

// A brand-new account: nothing logged and nothing set up yet.
window.__compoundNeedsOnboarding = (log) => {
  if (!log) return true;
  const empty = (v) => !v || (typeof v === "object" && Object.keys(v).length === 0);
  const s = log.settings || {};
  if (s.onboarded || s.trackers) return false;
  return empty(log.days) && empty(log.workouts);
};
