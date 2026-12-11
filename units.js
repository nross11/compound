// Compound weight units.
// Every weight is stored in pounds. This file converts for display and input
// when the account's settings say kilograms (settings.unit === "kg").
// Used by engine.js, logassist.js, the Train and Settings bundles, and the
// app.js patches in scripts/patch-units.mjs (window.__cw / window.__cu).
(function (root) {
  "use strict";

  var KG = 0.45359237; // kg in one lb
  var KEY = "foodlog:v5";
  var cache = null, cachedAt = 0;

  function unit() {
    if (cache && Date.now() - cachedAt < 1000) return cache;
    var u = "lb";
    try {
      var d = root.compoundStore ? root.compoundStore.read() : JSON.parse(root.localStorage.getItem(KEY) || "null");
      if (d && d.settings && d.settings.unit === "kg") u = "kg";
    } catch (e) {}
    cache = u; cachedAt = Date.now();
    return u;
  }
  function isKg() { return unit() === "kg"; }
  function forget() { cache = null; }

  // A stored lb value in the display unit, as a number.
  // kg: quarter-kilo values entered in kg (21.25) show as entered; anything
  // else shows to 1 decimal (45 lb -> 20.4 kg). lb: as stored, to 2 decimals.
  function show(lb) {
    if (lb == null || lb === "") return lb;
    var n = Number(lb);
    if (!isFinite(n)) return lb;
    if (!isKg()) return Math.round(n * 100) / 100;
    var kg = n * KG;
    var q = Math.round(kg * 4) / 4;
    if (Math.abs(kg - q) < 0.002) return q;
    return Math.round(kg * 10) / 10;
  }
  // A number typed or stepped in the display unit, in lb for storing.
  // kg keeps 4 decimals in lb so the kg value comes back exactly.
  function toLb(v) {
    if (v == null || v === "") return v;
    var n = Number(v);
    if (!isFinite(n)) return v;
    if (!isKg()) return n;
    return Math.round((n / KG) * 10000) / 10000;
  }
  function fmt(lb) { var v = show(lb); return v == null || v === "" ? "" : String(v); }
  function label() { return unit(); }

  var api = { KG: KG, unit: unit, isKg: isKg, show: show, toLb: toLb, fmt: fmt, label: label, forget: forget };
  root.compoundUnits = api;
  // Averages and rates (Dashboard): plain rounding, no quarter-kilo snap.
  function avg(lb) { var n = Number(lb); if (lb == null || !isFinite(n)) return lb; return Math.round((isKg() ? n * KG : n) * 10) / 10; }
  function rate(lbPerWeek) { var n = Number(lbPerWeek); if (!isFinite(n)) return lbPerWeek; return isKg() ? +(n * KG).toFixed(2) : n; }
  // Dashboard weekly-average chart rows with avg in the display unit.
  function rows(list) { return isKg() && Array.isArray(list) ? list.map(function (r) { return Object.assign({}, r, { avg: avg(r.avg) }); }) : list; }
  api.avg = avg; api.rate = rate; api.rows = rows;

  // Short names for the app.js patches (scripts/patch-units.mjs).
  root.__cw = show;
  root.__cu = label;
  root.__cwa = avg;
  root.__cwr = rate;
  root.__cwd = rows;
})(typeof window !== "undefined" ? window : globalThis);
