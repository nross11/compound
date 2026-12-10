// Compound sync layer.
// The app reads and writes through window.storage; this file provides that
// object, keeps localStorage as the on-device copy, and syncs the main log
// key with the signed-in user's copy on the server. It loads app.js once the
// user is signed in (or right away when offline, using the local copy).
(function () {
  "use strict";

  var KEY = "foodlog:v5";
  var META = "healthlog:sync";
  var BACKUP = "healthlog:local-backup";
  var PUSH_DELAY = 1200;

  // ---------- small helpers ----------
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }

  // meta.items maps each item path to [server version, hash of its JSON] as
  // of the last sync, so a save only sends the items that changed.
  function freshMeta() { return { format: 2, rev: 0, items: {}, dirty: false, email: null }; }
  function readMeta() {
    try { return Object.assign(freshMeta(), JSON.parse(lsGet(META) || "{}")); }
    catch (e) { return freshMeta(); }
  }
  var meta = readMeta();
  // A device last synced by the old whole-record code starts over from the server.
  if (meta.format !== 2) meta = Object.assign(freshMeta(), { email: meta.email, dirty: meta.dirty, legacy: true });
  function saveMeta() { lsSet(META, JSON.stringify(meta)); }

  function api(path, opts) {
    opts = opts || {};
    var headers = { "Accept": "application/json" };
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    return fetch(path, {
      method: opts.method || "GET",
      headers: headers,
      credentials: "same-origin",
      cache: "no-store",
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { status: res.status, data: data };
      });
    });
  }

  function backupLocal(value) {
    if (value) lsSet(BACKUP, JSON.stringify({ savedAt: new Date().toISOString(), value: value }));
  }

  // ---------- status pill (only shown when something needs attention) ----------
  var pill;
  function status(text, action) {
    if (!pill) {
      pill = document.createElement("div");
      pill.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);bottom:calc(env(safe-area-inset-bottom,0px) + 150px);" +
        "z-index:9999;background:#1e293b;color:#e2e8f0;border:1px solid #334155;border-radius:999px;padding:6px 14px;" +
        "font:500 12px/1.4 -apple-system,system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.4);display:none;cursor:default";
      document.body.appendChild(pill);
    }
    if (!text) { pill.style.display = "none"; return; }
    pill.textContent = text;
    pill.onclick = action || null;
    pill.style.cursor = action ? "pointer" : "default";
    pill.style.display = "block";
  }

  // ---------- splitting the log into items ----------
  // Must match splitLog/assembleLog in worker.js.
  var SPLIT_FIELDS = ["days", "workouts"];
  function splitLog(log) {
    var items = {};
    Object.keys(log || {}).forEach(function (field) {
      var v = log[field];
      if (SPLIT_FIELDS.indexOf(field) >= 0 && v && typeof v === "object" && !Array.isArray(v)) {
        Object.keys(v).forEach(function (id) { items[field + "/" + id] = JSON.stringify(v[id]); });
      } else {
        items[field] = JSON.stringify(v);
      }
    });
    return items;
  }
  function setItem(log, path, value) {
    var slash = path.indexOf("/");
    if (slash > 0) {
      var field = path.slice(0, slash), id = path.slice(slash + 1);
      if (!log[field] || typeof log[field] !== "object") log[field] = {};
      if (value === null) delete log[field][id]; else log[field][id] = JSON.parse(value);
    } else if (value === null) delete log[path];
    else log[path] = JSON.parse(value);
  }
  function hash(str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(36) + "." + str.length;
  }
  function remember(path, version, value) {
    if (value === null) delete meta.items[path]; else meta.items[path] = [version, hash(value)];
  }
  function itemsUrl(extra) { return "/api/items?key=" + encodeURIComponent(KEY) + (extra || ""); }
  function blank() { var log = {}; SPLIT_FIELDS.forEach(function (f) { log[f] = {}; }); return log; }

  // Take the server's copy of items this device also changed. The device's
  // whole log is kept in the local backup first.
  var backedUp = false;
  function takeServer(log, list) {
    if (!list.length) return false;
    if (!backedUp) { backupLocal(lsGet(KEY)); backedUp = true; }
    list.forEach(function (it) { setItem(log, it.path, it.value); remember(it.path, it.version, it.value); });
    meta.conflict = true;
    return true;
  }

  var appLoaded = false;
  function reloadIfRunning() { if (appLoaded) location.reload(); }

  // ---------- pushing local changes ----------
  var pushTimer = null;
  var pushing = null;
  var signedOut = false;
  var CHUNK = 200;

  function schedulePush() {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(push, PUSH_DELAY);
  }

  function changedItems(log) {
    var items = splitLog(log), changes = [];
    Object.keys(items).forEach(function (path) {
      var m = meta.items[path];
      if (!m || m[1] !== hash(items[path])) changes.push({ path: path, value: items[path], baseVersion: m ? m[0] : 0 });
    });
    Object.keys(meta.items).forEach(function (path) {
      if (!(path in items)) changes.push({ path: path, value: null, baseVersion: meta.items[path][0] });
    });
    return changes;
  }

  function handleFailure(r) {
    if (r.status === 401) {
      signedOut = true;
      status("Signed out. Tap to sign in and sync", function () { location.reload(); });
    } else if (r.status === 413) {
      status("Log too large to sync. Saved on this device only");
    } else {
      status("Couldn't sync. Will retry");
    }
  }

  function push() {
    clearTimeout(pushTimer);
    if (pushing) { return pushing.then(function () { if (meta.dirty) return push(); }); }
    if (!meta.dirty || signedOut) return Promise.resolve();
    var raw = lsGet(KEY);
    var log; try { log = JSON.parse(raw); } catch (e) { log = null; }
    if (!log) return Promise.resolve();
    var changes = changedItems(log);
    if (!changes.length) { meta.dirty = false; saveMeta(); return Promise.resolve(); }

    var gotConflicts = false, needPull = false, failed = false;
    function sendChunk(i) {
      if (i >= changes.length) return Promise.resolve();
      var chunk = changes.slice(i, i + CHUNK);
      return api(itemsUrl(), { method: "POST", body: { changes: chunk } }).then(function (r) {
        if (r.status !== 200) { failed = true; handleFailure(r); return; }
        var byPath = {};
        chunk.forEach(function (c) { byPath[c.path] = c; });
        r.data.saved.forEach(function (s) { remember(s.path, s.version, byPath[s.path].value); });
        if (takeServer(log, r.data.conflicts)) gotConflicts = true;
        // Someone else saved in between: fetch their changes afterwards.
        if (r.data.rev !== meta.rev + 1) needPull = true; else meta.rev = r.data.rev;
        saveMeta();
        return sendChunk(i + CHUNK);
      });
    }

    pushing = sendChunk(0)
      .then(function () {
        if (failed) return;
        if (gotConflicts) {
          lsSet(KEY, JSON.stringify(log));
          meta.dirty = false; saveMeta();
          reloadIfRunning();
          return;
        }
        // Only clear dirty if nothing changed while we were uploading.
        if (lsGet(KEY) === raw) meta.dirty = false;
        saveMeta();
        status(null);
        if (needPull) return pull().then(function (changed) { if (changed) reloadIfRunning(); });
      })
      .catch(function () { status("Offline. Changes saved on this device"); })
      .then(function () {
        pushing = null;
        // Retry later if something is still unsent; "online"/foreground events also retry.
        if (meta.dirty && !signedOut) { clearTimeout(pushTimer); pushTimer = setTimeout(push, 15000); }
      });
    return pushing;
  }

  // Fetch items other devices changed since the last sync and fold them into
  // this device's log. Resolves true if the log changed.
  function pull() {
    return api(itemsUrl("&since=" + meta.rev)).then(function (r) {
      if (r.status !== 200) { handleFailure(r); return false; }
      if (!r.data.items.length) { meta.rev = r.data.rev; saveMeta(); return false; }
      var log; try { log = JSON.parse(lsGet(KEY) || "null"); } catch (e) { log = null; }
      log = log || blank();
      var local = splitLog(log), changed = false, clashes = [];
      r.data.items.forEach(function (it) {
        var mine = local.hasOwnProperty(it.path) ? local[it.path] : null;
        var m = meta.items[it.path];
        var editedHere = m ? mine === null || hash(mine) !== m[1] : mine !== null;
        if (mine === it.value) { remember(it.path, it.version, it.value); return; }
        if (editedHere && meta.dirty) { clashes.push(it); return; }
        setItem(log, it.path, it.value); remember(it.path, it.version, it.value); changed = true;
      });
      if (takeServer(log, clashes)) changed = true;
      meta.rev = r.data.rev;
      if (changed) lsSet(KEY, JSON.stringify(log));
      saveMeta();
      return changed;
    });
  }

  // ---------- shared store ----------
  // The Train screen (train.js) owns workouts, exercises and templates. The
  // older app bundle still saves the whole log on every change, so when it
  // writes we keep the stored copy of those fields instead of its stale one.
  var TRAIN_FIELDS = ["workouts", "exercises", "templates"];
  function readLog() { try { return JSON.parse(lsGet(KEY) || "null"); } catch (e) { return null; } }
  function markChanged() { meta.dirty = true; saveMeta(); schedulePush(); }
  window.compoundStore = {
    read: readLog,
    write: function (mutate) {
      var data = readLog() || {};
      mutate(data);
      if (!lsSet(KEY, JSON.stringify(data))) return false;
      markChanged();
      try { window.dispatchEvent(new Event("compound:changed")); } catch (e) {}
      return true;
    },
    // Upload pending changes now (Settings saves, then reloads the page).
    flush: function () { return push(); },
  };
  // ---------- iPhone steps ----------
  // Step counts sent by the iPhone Shortcut wait on the server; copy any new
  // ones into the log. Each count is copied once, so a step count typed in
  // by hand stays until the Shortcut sends a different number for that day.
  var STEPS_APPLIED = "compound:steps-applied";
  function ymd(d) { return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2); }
  function pullSteps() {
    var since = ymd(new Date(Date.now() - 10 * 86400000));
    return api("/api/steps?since=" + since).then(function (r) {
      if (r.status !== 200 || !r.data || !Array.isArray(r.data.days) || !r.data.days.length) return false;
      var applied = {};
      try { applied = JSON.parse(lsGet(STEPS_APPLIED) || "{}") || {}; } catch (e) {}
      var fresh = r.data.days.filter(function (x) { return x.updatedAt > (applied[x.date] || 0); });
      if (!fresh.length || !readLog()) return false;
      var changed = false;
      var ok = window.compoundStore.write(function (d) {
        d.days = d.days || {};
        fresh.forEach(function (x) {
          var day = d.days[x.date];
          if (Array.isArray(day)) day = { entries: day, weight: null, steps: null };
          day = day || { entries: [], weight: null, steps: null };
          if (day.steps !== x.steps) { day.steps = x.steps; changed = true; }
          d.days[x.date] = day;
        });
      });
      if (!ok) return false;
      fresh.forEach(function (x) { applied[x.date] = x.updatedAt; });
      Object.keys(applied).forEach(function (k) { if (k < since) delete applied[k]; });
      lsSet(STEPS_APPLIED, JSON.stringify(applied));
      return changed;
    }).catch(function () { return false; });
  }

  function keepTrainFields(v) {
    var current = readLog();
    if (!current) return v;
    try {
      var incoming = JSON.parse(v);
      // Keep our copy unless it's empty (e.g. a brand-new log the app is filling with defaults).
      TRAIN_FIELDS.forEach(function (f) {
        var c = current[f];
        var hasData = Array.isArray(c) ? c.length > 0 : c && typeof c === "object" && Object.keys(c).length > 0;
        if (hasData) incoming[f] = c;
      });
      return JSON.stringify(incoming);
    } catch (e) { return v; }
  }

  // ---------- the storage object the app uses ----------
  window.storage = {
    get: async function (k) { var v = lsGet(k); return v === null ? null : { key: k, value: v }; },
    set: async function (k, v) {
      if (k === KEY && !window.__compoundRestoring) v = keepTrainFields(v);
      if (!lsSet(k, v)) return null;
      if (k === KEY) { meta.dirty = true; saveMeta(); schedulePush(); }
      return { key: k, value: v };
    },
    delete: async function (k) { lsDel(k); return { key: k, deleted: true }; },
    list: async function (prefix) {
      prefix = prefix || "";
      var keys = [];
      try { keys = Object.keys(localStorage).filter(function (k) { return k.indexOf(prefix) === 0; }); } catch (e) {}
      return { keys: keys };
    },
  };

  // ---------- first sync on load ----------
  function reconcile() {
    if (meta.legacy || !meta.rev) {
      // First sync with per-item saving: the server's copy is the truth.
      return api(itemsUrl("&since=0")).then(function (r) {
        if (r.status !== 200) throw new Error("items " + r.status);
        var local = lsGet(KEY);
        meta.items = {}; meta.rev = r.data.rev;
        if (!r.data.items.length) {
          // Nothing on the server yet: this device's log becomes the synced copy.
          delete meta.legacy;
          meta.dirty = local != null; saveMeta();
          return push();
        }
        var log = blank();
        r.data.items.forEach(function (it) { setItem(log, it.path, it.value); remember(it.path, it.version, it.value); });
        var value = JSON.stringify(log);
        // Unsent changes from before are kept in the local backup, not merged.
        if (local != null && meta.dirty && local !== value) backupLocal(local);
        lsSet(KEY, value);
        delete meta.legacy;
        meta.dirty = false; saveMeta();
      });
    }
    if (meta.dirty) return push();
    return pull();
  }

  // When the app comes back to the foreground, pick up changes from other devices.
  var checking = false;
  function checkForUpdates() {
    if (checking || signedOut || document.visibilityState !== "visible") return;
    if (meta.dirty) { push(); return; }
    checking = true;
    pull().then(function (changed) {
      // Then copy in any new steps from the iPhone; that's a normal local save.
      return pullSteps().then(function (gotSteps) {
        if (gotSteps) return Promise.resolve(push()).then(reloadIfRunning);
        if (changed && !meta.dirty) reloadIfRunning();
        else if (!signedOut) status(null);
      });
    }).catch(function () {}).then(function () { checking = false; });
  }

  // ---------- sign-in screen ----------
  function showSignIn(config) {
    return new Promise(function (resolve) {
      var root = document.createElement("div");
      root.id = "hl-signin";
      root.style.cssText = "min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:20px;" +
        "padding:24px;background:#111827;color:#e2e8f0;font:15px/1.5 -apple-system,system-ui,sans-serif;text-align:center";
      root.innerHTML =
        '<img src="icon-192.png" alt="" width="72" height="72" style="border-radius:16px">' +
        '<div><div id="hl-name" style="font-size:22px;font-weight:700;color:#f8fafc"></div>' +
        '<div style="color:#94a3b8;margin-top:4px">Sign in to keep your log in sync across your devices.</div></div>' +
        '<div id="hl-gbtn" style="min-height:44px"></div>' +
        '<div id="hl-err" style="color:#f87171;font-size:13px;min-height:20px"></div>';
      document.getElementById("root").appendChild(root);
      root.querySelector("#hl-name").textContent = document.title; // app name lives in index.html
      var err = root.querySelector("#hl-err");

      function done(data) {
        root.remove();
        resolve(data);
      }
      function onCredential(resp) {
        err.textContent = "";
        api("/api/auth/google", { method: "POST", body: { credential: resp.credential } }).then(function (r) {
          if (r.status === 200) done(r.data);
          else if (r.data.error === "not_invited") err.textContent = "This Google account hasn't been invited yet.";
          else err.textContent = "Sign-in didn't work. Please try again.";
        }).catch(function () { err.textContent = "No connection. Check your internet and try again."; });
      }

      var isLocal = location.hostname === "localhost" || location.hostname === "127.0.0.1";
      if (isLocal) {
        var dev = document.createElement("button");
        dev.textContent = "Dev sign-in (local only)";
        dev.style.cssText = "background:#334155;color:#fff;border:0;border-radius:8px;padding:10px 16px;font:inherit";
        dev.onclick = function () {
          api("/api/auth/dev", { method: "POST", body: { email: "dev@example.com" } }).then(function (r) {
            if (r.status === 200) done(r.data); else err.textContent = "Dev sign-in is off (set DEV_LOGIN=1 in .dev.vars).";
          });
        };
        root.insertBefore(dev, err);
      }

      if (!config.googleClientId) {
        if (!isLocal) err.textContent = "Sign-in isn't set up yet.";
        return;
      }
      var s = document.createElement("script");
      s.src = "https://accounts.google.com/gsi/client";
      s.async = true;
      s.onload = function () {
        google.accounts.id.initialize({
          client_id: config.googleClientId,
          callback: onCredential,
          auto_select: true,
          itp_support: true,
        });
        google.accounts.id.renderButton(root.querySelector("#hl-gbtn"), {
          theme: "filled_black", size: "large", shape: "pill", text: "signin_with", width: 260,
        });
      };
      s.onerror = function () { err.textContent = "Couldn't load Google sign-in. Check your connection."; };
      document.head.appendChild(s);
    });
  }

  // ---------- boot ----------
  function loadApp() {
    appLoaded = true;
    var s = document.createElement("script");
    s.src = "app.js";
    document.body.appendChild(s);
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible") checkForUpdates(); else if (meta.dirty) push();
    });
    window.addEventListener("online", function () { if (meta.dirty) push(); else checkForUpdates(); });
    if (meta.conflict) {
      meta.conflict = false; saveMeta();
      status("Another device saved first, so its log was kept. This device's last changes were set aside.", function () { status(null); });
    }
  }

  function boot() {
    api("/api/me").then(function (r) {
      if (r.status === 200) return r.data;
      if (r.status === 401) {
        return api("/api/config").then(function (c) { return showSignIn(c.data || {}); });
      }
      throw new Error("me " + r.status);
    }).then(function (user) {
      // A different person signed in on this device: don't mix their logs.
      if (meta.email && user.email && meta.email !== user.email) {
        backupLocal(lsGet(KEY));
        ["foodlog:v5", "foodlog:v4", "foodlog:v3", "foodlog:v2"].forEach(lsDel);
        meta = Object.assign(freshMeta(), { email: meta.email });
      }
      meta.email = user.email; saveMeta();
      return reconcile().then(pullSteps);
    }).then(function () {
      loadApp();
    }).catch(function () {
      // Offline or server trouble: run on this device's copy and sync later.
      loadApp();
      status("Offline. Changes saved on this device");
    });
  }

  window.healthLogSignOut = function () {
    return api("/api/logout", { method: "POST", body: {} }).then(function () { location.reload(); });
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
})();
