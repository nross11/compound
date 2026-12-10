// Compound API: Google sign-in, sessions, per-user data sync, and the
// optional Claude fallback for food entries the app can't read on its own.
// Static files are served by the assets binding; only /api/* reaches this code.

import Anthropic from "@anthropic-ai/sdk";

const SESSION_COOKIE = "hl_session";
const SESSION_DAYS = 180;
const DATA_KEYS = new Set(["foodlog:v5"]);
const MAX_VALUE_BYTES = 1_900_000; // D1 rows top out around 2 MB
const GOOGLE_ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);
const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      return await handleApi(request, env, url);
    } catch (err) {
      console.error(err);
      return json({ error: "server_error" }, 500);
    }
  },
};

async function handleApi(request, env, url) {
  const { pathname } = url;
  const method = request.method;

  // The iPhone Shortcut posts steps with its own key, not the sign-in
  // cookie, so it is the one call that doesn't come from our page.
  if (pathname === "/api/steps/push" && method === "POST") {
    return pushSteps(request, env);
  }

  // Every state-changing call must come from our own page.
  if (method !== "GET" && method !== "HEAD") {
    const origin = request.headers.get("Origin");
    if (origin !== url.origin) return json({ error: "bad_origin" }, 403);
  }

  if (pathname === "/api/config" && method === "GET") {
    return json({ googleClientId: env.GOOGLE_CLIENT_ID || null });
  }

  if (pathname === "/api/auth/google" && method === "POST") {
    const body = await request.json().catch(() => null);
    if (!body || typeof body.credential !== "string") return json({ error: "bad_request" }, 400);
    const claims = await verifyGoogleIdToken(body.credential, env.GOOGLE_CLIENT_ID);
    if (!claims) return json({ error: "invalid_token" }, 401);
    if (!isAllowed(claims.email, env.ALLOWED_EMAILS)) return json({ error: "not_invited" }, 403);
    return startSession(env, claims);
  }

  if (pathname === "/api/auth/dev" && method === "POST") {
    // Local testing only: needs DEV_LOGIN=1 in .dev.vars and a localhost URL.
    if (env.DEV_LOGIN !== "1" || !["localhost", "127.0.0.1"].includes(url.hostname)) {
      return json({ error: "not_found" }, 404);
    }
    const body = await request.json().catch(() => ({}));
    const email = String(body.email || "dev@example.com");
    return startSession(env, { sub: "dev:" + email, email, name: "Dev" });
  }

  if (pathname === "/api/logout" && method === "POST") {
    const token = getCookie(request, SESSION_COOKIE);
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
    return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0) });
  }

  const user = await currentUser(request, env);
  if (!user) return json({ error: "signed_out" }, 401);

  if (pathname === "/api/ai/status" && method === "GET") {
    return json({ enabled: aiConfigured(env), dailyLimit: aiDailyLimit(env) });
  }

  if (pathname === "/api/ai" && method === "POST") {
    return estimateFood(request, env, user);
  }

  if (pathname === "/api/me" && method === "GET") {
    return json({ email: user.email, name: user.name });
  }

  if (pathname === "/api/items") {
    const key = url.searchParams.get("key") || "foodlog:v5";
    if (!DATA_KEYS.has(key)) return json({ error: "bad_key" }, 400);
    await ensureItems(env, user.id, key);

    if (method === "GET") {
      // Everything changed after `since` (0 = the whole log). Deleted items
      // are only sent to devices that already had them.
      const since = Math.max(0, Number.parseInt(url.searchParams.get("since") || "0", 10) || 0);
      const state = await env.DB.prepare("SELECT rev FROM user_items_state WHERE user_id = ? AND key = ?").bind(user.id, key).first();
      const rows = await env.DB.prepare(
        "SELECT path, value, version FROM user_items WHERE user_id = ? AND key = ? AND rev > ?" + (since === 0 ? " AND value IS NOT NULL" : "")
      ).bind(user.id, key, since).all();
      return json({ rev: state?.rev ?? 0, items: rows.results.map(itemOut) });
    }

    if (method === "POST") {
      const body = await request.json().catch(() => null);
      const changes = body && body.changes;
      if (!Array.isArray(changes) || changes.length === 0 || changes.length > MAX_CHANGES) return json({ error: "bad_request" }, 400);
      const seen = new Set();
      for (const c of changes) {
        if (!c || typeof c.path !== "string" || !validPath(c.path) || seen.has(c.path) || !Number.isInteger(c.baseVersion) || c.baseVersion < 0) {
          return json({ error: "bad_request" }, 400);
        }
        seen.add(c.path);
        if (c.value !== null) {
          if (typeof c.value !== "string") return json({ error: "bad_request" }, 400);
          if (new TextEncoder().encode(c.value).length > MAX_ITEM_BYTES) return json({ error: "too_large", path: c.path }, 413);
          try { JSON.parse(c.value); } catch { return json({ error: "not_json" }, 400); }
        }
      }
      const count = await env.DB.prepare("SELECT count(*) AS n FROM user_items WHERE user_id = ? AND key = ?").bind(user.id, key).first();
      if (count.n + changes.length > MAX_ITEMS) return json({ error: "too_large" }, 413);

      // One transaction: bump the change counter, then write each item only if
      // nobody else changed it since this device last saw it.
      const now = Date.now();
      const REV = "(SELECT rev FROM user_items_state WHERE user_id = ? AND key = ?)";
      const stmts = [env.DB.prepare("UPDATE user_items_state SET rev = rev + 1 WHERE user_id = ? AND key = ?").bind(user.id, key)];
      for (const c of changes) {
        if (c.baseVersion === 0) {
          // New item. A deleted item with the same path can be brought back.
          stmts.push(env.DB.prepare(
            `INSERT INTO user_items (user_id, key, path, value, version, rev, updated_at) VALUES (?, ?, ?, ?, 1, ${REV}, ?) ` +
            `ON CONFLICT(user_id, key, path) DO UPDATE SET value = excluded.value, version = user_items.version + 1, rev = excluded.rev, updated_at = excluded.updated_at ` +
            `WHERE user_items.value IS NULL`
          ).bind(user.id, key, c.path, c.value, user.id, key, now));
        } else {
          stmts.push(env.DB.prepare(
            `UPDATE user_items SET value = ?, version = version + 1, rev = ${REV}, updated_at = ? WHERE user_id = ? AND key = ? AND path = ? AND version = ?`
          ).bind(c.value, user.id, key, now, user.id, key, c.path, c.baseVersion));
        }
      }
      const results = await env.DB.batch(stmts);
      const okPaths = [], failed = [];
      changes.forEach((c, i) => (results[i + 1].meta.changes === 1 ? okPaths : failed).push(c.path));

      const state = await env.DB.prepare("SELECT rev FROM user_items_state WHERE user_id = ? AND key = ?").bind(user.id, key).first();
      const saved = await selectItems(env, user.id, key, okPaths);
      // For clashes, hand back the server's copy so the device can take it.
      const conflicts = await selectItems(env, user.id, key, failed);
      // An item the server has never had reads as deleted.
      const missing = failed.filter((p) => !conflicts.some((r) => r.path === p));
      return json({
        rev: state.rev,
        saved: saved.map((r) => ({ path: r.path, version: r.version })),
        conflicts: conflicts.map(itemOut).concat(missing.map((p) => ({ path: p, value: null, version: 0 }))),
      });
    }
  }

  if (pathname === "/api/steps/key") {
    await ensureStepsTables(env);
    if (method === "GET") {
      const row = await env.DB.prepare(
        "SELECT created_at, last_used_at FROM sync_tokens WHERE user_id = ? ORDER BY created_at DESC LIMIT 1"
      ).bind(user.id).first();
      const last = await env.DB.prepare(
        "SELECT date, steps, updated_at FROM synced_steps WHERE user_id = ? ORDER BY updated_at DESC, date DESC LIMIT 1"
      ).bind(user.id).first();
      return json({
        hasKey: Boolean(row), createdAt: row?.created_at ?? null, lastUsedAt: row?.last_used_at ?? null,
        last: last ? { date: last.date, steps: last.steps, at: last.updated_at } : null,
        pushUrl: url.origin + "/api/steps/push",
        shortcutUrl: env.STEPS_SHORTCUT_URL || null,
      });
    }
    if (method === "POST") {
      // A new key replaces the old one, so a lost phone can be cut off.
      const token = "cs_" + randomToken();
      const now = Date.now();
      await env.DB.batch([
        env.DB.prepare("DELETE FROM sync_tokens WHERE user_id = ?").bind(user.id),
        env.DB.prepare("INSERT INTO sync_tokens (token_hash, user_id, created_at) VALUES (?, ?, ?)").bind(await sha256(token), user.id, now),
      ]);
      return json({ key: token, createdAt: now, pushUrl: url.origin + "/api/steps/push" });
    }
    if (method === "DELETE") {
      await env.DB.prepare("DELETE FROM sync_tokens WHERE user_id = ?").bind(user.id).run();
      return json({ ok: true });
    }
  }

  if (pathname === "/api/steps" && method === "GET") {
    await ensureStepsTables(env);
    const since = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("since") || "") ? url.searchParams.get("since") : "0000-00-00";
    const { results } = await env.DB.prepare(
      "SELECT date, steps, updated_at FROM synced_steps WHERE user_id = ? AND date >= ? ORDER BY date LIMIT 400"
    ).bind(user.id, since).all();
    return json({ days: results.map((r) => ({ date: r.date, steps: r.steps, updatedAt: r.updated_at })) });
  }

  if (pathname === "/api/data") {
    const key = url.searchParams.get("key") || "foodlog:v5";
    if (!DATA_KEYS.has(key)) return json({ error: "bad_key" }, 400);
    const migrated = await env.DB.prepare("SELECT rev FROM user_items_state WHERE user_id = ? AND key = ?").bind(user.id, key).first();

    if (migrated) {
      // This log is stored per item now. An app copy from before the change
      // (an old open tab) still calls here: give it the whole log, rebuilt,
      // and refuse its whole-record saves so it reloads into the new code.
      const fakeVersion = LEGACY_VERSION_BASE + migrated.rev;
      if (method === "GET" && url.searchParams.get("meta") === "1") return json({ version: fakeVersion, updatedAt: null });
      const value = await assembleLog(env, user.id, key);
      if (method === "GET") return json({ value, version: fakeVersion, updatedAt: null });
      if (method === "PUT") return json({ error: "conflict", value, version: fakeVersion, updatedAt: null }, 409);
    }

    if (method === "GET" && url.searchParams.get("meta") === "1") {
      const row = await env.DB.prepare(
        "SELECT version, updated_at FROM user_data WHERE user_id = ? AND key = ?"
      ).bind(user.id, key).first();
      return json({ version: row?.version ?? 0, updatedAt: row?.updated_at ?? null });
    }

    if (method === "GET") {
      const row = await env.DB.prepare(
        "SELECT value, version, updated_at FROM user_data WHERE user_id = ? AND key = ?"
      ).bind(user.id, key).first();
      return json(row ? { value: row.value, version: row.version, updatedAt: row.updated_at } : { value: null, version: 0 });
    }

    if (method === "PUT") {
      const body = await request.json().catch(() => null);
      if (!body || typeof body.value !== "string" || !Number.isInteger(body.baseVersion)) {
        return json({ error: "bad_request" }, 400);
      }
      if (new TextEncoder().encode(body.value).length > MAX_VALUE_BYTES) return json({ error: "too_large" }, 413);
      try { JSON.parse(body.value); } catch { return json({ error: "not_json" }, 400); }

      const now = Date.now();
      let result;
      if (body.baseVersion === 0) {
        result = await env.DB.prepare(
          "INSERT INTO user_data (user_id, key, value, version, updated_at) VALUES (?, ?, ?, 1, ?) ON CONFLICT DO NOTHING"
        ).bind(user.id, key, body.value, now).run();
      } else {
        result = await env.DB.prepare(
          "UPDATE user_data SET value = ?, version = version + 1, updated_at = ? WHERE user_id = ? AND key = ? AND version = ?"
        ).bind(body.value, now, user.id, key, body.baseVersion).run();
      }
      if (result.meta.changes === 1) return json({ version: body.baseVersion + 1, updatedAt: now });

      // Someone else (another device) saved first: hand back the newer copy.
      const row = await env.DB.prepare(
        "SELECT value, version, updated_at FROM user_data WHERE user_id = ? AND key = ?"
      ).bind(user.id, key).first();
      return json({ error: "conflict", value: row?.value ?? null, version: row?.version ?? 0, updatedAt: row?.updated_at }, 409);
    }
  }

  return json({ error: "not_found" }, 404);
}

// ---- per-item storage ----
// The log is one JSON object. "days" and "workouts" are split one entry per
// item; every other top-level field is one item. Splitting and joining must
// match splitLog/joinLog in sync.js.
const SPLIT_FIELDS = ["days", "workouts"];
const MAX_ITEM_BYTES = 200_000;
const MAX_ITEMS = 50_000;
const MAX_CHANGES = 500;
const LEGACY_VERSION_BASE = 1_000_000;

function validPath(p) {
  return /^(days|workouts)\/[A-Za-z0-9_.:-]{1,80}$/.test(p) || /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(p);
}

function splitLog(log) {
  const items = new Map();
  for (const [field, v] of Object.entries(log || {})) {
    if (SPLIT_FIELDS.includes(field) && v && typeof v === "object" && !Array.isArray(v)) {
      for (const [id, entry] of Object.entries(v)) items.set(field + "/" + id, JSON.stringify(entry));
    } else {
      items.set(field, JSON.stringify(v));
    }
  }
  return items;
}

function itemOut(r) {
  return { path: r.path, value: r.value, version: r.version };
}

async function selectItems(env, userId, key, paths) {
  const out = [];
  for (let i = 0; i < paths.length; i += 90) {
    const chunk = paths.slice(i, i + 90);
    const rows = await env.DB.prepare(
      `SELECT path, value, version FROM user_items WHERE user_id = ? AND key = ? AND path IN (${chunk.map(() => "?").join(",")})`
    ).bind(userId, key, ...chunk).all();
    out.push(...rows.results);
  }
  return out;
}

async function assembleLog(env, userId, key) {
  const rows = await env.DB.prepare(
    "SELECT path, value FROM user_items WHERE user_id = ? AND key = ? AND value IS NOT NULL ORDER BY path"
  ).bind(userId, key).all();
  const log = {};
  for (const f of SPLIT_FIELDS) log[f] = {};
  for (const r of rows.results) {
    const slash = r.path.indexOf("/");
    if (slash > 0) log[r.path.slice(0, slash)][r.path.slice(slash + 1)] = JSON.parse(r.value);
    else log[r.path] = JSON.parse(r.value);
  }
  return JSON.stringify(log);
}

// First time a user reaches the per-item API, split their old whole record
// into items. The old row is copied to user_data_backup and left in place,
// untouched, so the change can be undone (scripts/items-rollback.mjs).
async function ensureItems(env, userId, key) {
  const state = await env.DB.prepare("SELECT rev FROM user_items_state WHERE user_id = ? AND key = ?").bind(userId, key).first();
  if (state) return;
  const old = await env.DB.prepare("SELECT value, version FROM user_data WHERE user_id = ? AND key = ?").bind(userId, key).first();
  const now = Date.now();
  const stmts = [];
  if (old) {
    stmts.push(env.DB.prepare(
      "INSERT INTO user_data_backup (user_id, key, value, version, backed_up_at, note) " +
      "SELECT user_id, key, value, version, ?, 'before per-item split' FROM user_data u WHERE user_id = ? AND key = ? " +
      "AND NOT EXISTS (SELECT 1 FROM user_data_backup b WHERE b.user_id = u.user_id AND b.key = u.key AND b.version = u.version AND b.note = 'before per-item split')"
    ).bind(now, userId, key));
    for (const [path, value] of splitLog(JSON.parse(old.value))) {
      stmts.push(env.DB.prepare(
        "INSERT INTO user_items (user_id, key, path, value, version, rev, updated_at) VALUES (?, ?, ?, ?, 1, 1, ?) ON CONFLICT DO NOTHING"
      ).bind(userId, key, path, value, now));
    }
  }
  // Claimed last, so nobody sees the log as split until every item is in.
  // Each step is safe to repeat if two first requests race.
  stmts.push(env.DB.prepare(
    "INSERT INTO user_items_state (user_id, key, rev, migrated_from_version, migrated_at) VALUES (?, ?, 1, ?, ?) ON CONFLICT DO NOTHING"
  ).bind(userId, key, old ? old.version : null, now));
  for (let i = 0; i < stmts.length; i += 400) await env.DB.batch(stmts.slice(i, i + 400));
}

// ---- iPhone steps (Shortcut) ----
// The Shortcut sends {"date": "2026-11-27", "today": 8423, "yesterday": 11204}
// ("yesterday" optional), or {"date": ..., "steps": ...}, with the header
// "Authorization: Bearer <key>".
// Counts go into their own table; the app copies them into the log when it
// next opens, so this never races the log's version check.

let stepsTablesReady = false;
async function ensureStepsTables(env) {
  if (stepsTablesReady) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS sync_tokens (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at INTEGER NOT NULL, last_used_at INTEGER)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS sync_tokens_user ON sync_tokens(user_id)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS synced_steps (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, date TEXT NOT NULL, steps INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (user_id, date))"),
  ]);
  stepsTablesReady = true;
}

// Shortcuts may send numbers as text, with commas or decimals ("8,423.0").
function parseSteps(v) {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[,\s]/g, ""));
  if (!Number.isFinite(n) || n < 0 || n >= 200000) return NaN;
  return Math.round(n);
}

function localDate(timeZone, offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

async function pushSteps(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const token = /^Bearer\s+(\S+)$/i.exec(auth)?.[1];
  if (!token) return json({ error: "missing_key", message: "Add the header Authorization: Bearer <your key>." }, 401);
  await ensureStepsTables(env);
  const owner = await env.DB.prepare("SELECT user_id FROM sync_tokens WHERE token_hash = ?").bind(await sha256(token)).first();
  if (!owner) return json({ error: "bad_key", message: "That key isn't valid. Make a new one in Compound Settings." }, 401);

  const raw = await request.text();
  if (raw.length > 4000) return json({ error: "too_large" }, 413);
  let body;
  try { body = JSON.parse(raw || "{}"); } catch { return json({ error: "not_json", message: "Send the body as JSON." }, 400); }
  if (!body || typeof body !== "object") return json({ error: "bad_request" }, 400);

  // "today" means today where the phone is. Cloudflare's guess at the
  // caller's time zone is used unless the Shortcut sends a "timezone".
  const tz = typeof body.timezone === "string" ? body.timezone : (request.cf && request.cf.timezone) || "UTC";
  // The Shortcut should send the phone's own date ("date": "2026-11-27");
  // then "today" and "yesterday" count from it. Without it we fall back to
  // Cloudflare's guess at the caller's time zone, which a VPN can throw off.
  const anchor = typeof body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : null;
  const dayBefore = (d) => new Date(Date.parse(d + "T12:00:00Z") - 86400000).toISOString().slice(0, 10);
  const items = [];
  if (body.steps != null) items.push([body.date, body.steps]);
  if (body.today != null) items.push([anchor || "today", body.today]);
  if (body.yesterday != null) items.push([anchor ? dayBefore(anchor) : "yesterday", body.yesterday]);
  if (!items.length) return json({ error: "no_steps", message: 'Send {"today": <steps>}.' }, 400);

  const earliest = localDate(tz, -7), latest = localDate(tz, 1);
  const rows = [];
  for (const [d, s] of items) {
    const date = d == null || d === "today" ? localDate(tz) : d === "yesterday" ? localDate(tz, -1) : String(d);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < earliest || date > latest) {
      return json({ error: "bad_date", message: "Dates must be YYYY-MM-DD and within the last week." }, 400);
    }
    const steps = parseSteps(s);
    if (Number.isNaN(steps)) return json({ error: "bad_steps", message: "That step count looks off." }, 400);
    if (steps) rows.push({ date, steps }); // 0 or empty: nothing to record yet
  }

  const now = Date.now();
  const stmts = rows.map((r) => env.DB.prepare(
    "INSERT INTO synced_steps (user_id, date, steps, updated_at) VALUES (?, ?, ?, ?) " +
    "ON CONFLICT(user_id, date) DO UPDATE SET steps = excluded.steps, updated_at = excluded.updated_at WHERE steps != excluded.steps"
  ).bind(owner.user_id, r.date, r.steps, now));
  stmts.push(env.DB.prepare("UPDATE sync_tokens SET last_used_at = ? WHERE token_hash = ?").bind(now, await sha256(token)));
  await env.DB.batch(stmts);
  return json({ ok: true, saved: rows });
}

// ---- Claude fallback for food entries ----
// The app parses most entries on the device (engine.js). Only a food it
// doesn't recognise comes here, and only when an ANTHROPIC_API_KEY secret is
// set. Without the secret this stays off and the app asks for cal/protein.

const AI_MODEL = "claude-haiku-5-5";
const AI_MAX_TOKENS = 800;
const AI_MAX_BODY_BYTES = 60_000;
const AI_PROMPT_PREFIX = "You are the logging engine for a food tracker.";

function aiConfigured(env) {
  return Boolean(env.ANTHROPIC_API_KEY) && env.AI_ENABLED !== "0";
}

function aiDailyLimit(env) {
  const n = Number(env.AI_DAILY_LIMIT);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 50;
}

function aiError(status, message) {
  return json({ type: "error", error: { type: "estimate_error", message } }, status);
}

async function estimateFood(request, env, user) {
  if (!aiConfigured(env)) return aiError(503, "Estimates aren't switched on. Add cal/protein, like \"burrito 900/40\".");

  const raw = await request.text();
  if (raw.length > AI_MAX_BODY_BYTES) return aiError(413, "That entry is too long.");
  let body;
  try { body = JSON.parse(raw); } catch { return aiError(400, "Bad request."); }
  const { system, messages } = body || {};
  // Only the app's own food-logging prompt is accepted, with plain-text turns.
  if (typeof system !== "string" || !system.startsWith(AI_PROMPT_PREFIX) || system.length > 40_000) {
    return aiError(400, "Bad request.");
  }
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 16 ||
      !messages.every((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.length <= 4000)) {
    return aiError(400, "Bad request.");
  }

  // Per-user daily cap so one account can't run up the bill.
  const limit = aiDailyLimit(env);
  const day = new Date().toISOString().slice(0, 10);
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS ai_usage (user_id TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (user_id, day))"
  ).run();
  const row = await env.DB.prepare(
    "INSERT INTO ai_usage (user_id, day, count) VALUES (?, ?, 1) " +
    "ON CONFLICT(user_id, day) DO UPDATE SET count = count + 1 RETURNING count"
  ).bind(user.id, day).first();
  if (row.count > limit) {
    return aiError(429, `You've used today's ${limit} estimates. Add cal/protein for now, like "burrito 900/40". It resets at midnight UTC.`);
  }

  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 20_000 });
  let message;
  try {
    message = await client.messages.create({
      model: env.AI_MODEL || AI_MODEL,
      max_tokens: AI_MAX_TOKENS,
      // A short JSON reply; thinking adds time without helping here.
      thinking: { type: "disabled" },
      system,
      messages,
    });
  } catch (err) {
    console.error("estimate failed", err?.status, err?.message);
    if (err instanceof Anthropic.RateLimitError) return aiError(429, "Estimates are busy right now. Try again in a minute, or add cal/protein.");
    if (err instanceof Anthropic.AuthenticationError) return aiError(503, "Estimates aren't set up correctly on the server.");
    if (err instanceof Anthropic.APIConnectionError) return aiError(502, "Couldn't reach the estimate service. Try again, or add cal/protein.");
    return aiError(502, "The estimate failed. Try again, or add cal/protein.");
  }

  if (message.stop_reason === "refusal") return aiError(422, "Couldn't estimate that one. Add cal/protein instead.");
  const text = message.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  if (!text.trim()) return aiError(502, "The estimate came back empty. Try again, or add cal/protein.");
  // Same shape the app has always read: text blocks holding the JSON answer.
  return json({ content: [{ type: "text", text: capitalizeNames(text) }] }, 200, { "Cache-Control": "no-store" });
}

// Food names start with a capital letter, the same as typed entries.
function capitalizeNames(text) {
  try {
    const obj = JSON.parse(text.replace(/```json|```/g, "").trim());
    if (Array.isArray(obj.add)) {
      for (const item of obj.add) {
        if (item && typeof item.name === "string") item.name = item.name.charAt(0).toUpperCase() + item.name.slice(1);
      }
    }
    return JSON.stringify(obj);
  } catch {
    return text;
  }
}

async function startSession(env, claims) {
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO users (id, email, name, created_at, last_login_at) VALUES (?, ?, ?, ?, ?) " +
    "ON CONFLICT(id) DO UPDATE SET email = excluded.email, name = excluded.name, last_login_at = excluded.last_login_at"
  ).bind(claims.sub, claims.email, claims.name || null, now, now).run();

  const token = randomToken();
  const maxAge = SESSION_DAYS * 86400;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
    env.DB.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
      .bind(await sha256(token), claims.sub, now, now + maxAge * 1000),
  ]);
  return json({ email: claims.email, name: claims.name || null }, 200, { "Set-Cookie": sessionCookie(token, maxAge) });
}

async function currentUser(request, env) {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token) return null;
  return env.DB.prepare(
    "SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?"
  ).bind(await sha256(token), Date.now()).first();
}

function isAllowed(email, allowList) {
  if (!allowList || !allowList.trim()) return true;
  const allowed = allowList.split(/[\s,]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
  return allowed.includes(String(email).toLowerCase());
}

// ---- Google ID token check (RS256, signed by Google) ----

let jwksCache = { keys: null, expires: 0 };

async function googleKeys() {
  if (jwksCache.keys && Date.now() < jwksCache.expires) return jwksCache.keys;
  const res = await fetch(GOOGLE_JWKS_URL);
  if (!res.ok) throw new Error("jwks fetch failed: " + res.status);
  const { keys } = await res.json();
  const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get("Cache-Control") || "")?.[1] || 3600);
  jwksCache = { keys, expires: Date.now() + maxAge * 1000 };
  return keys;
}

async function verifyGoogleIdToken(token, clientId) {
  if (!clientId) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  let header, claims;
  try {
    header = JSON.parse(b64urlToString(parts[0]));
    claims = JSON.parse(b64urlToString(parts[1]));
  } catch { return null; }
  if (header.alg !== "RS256" || !header.kid) return null;

  const jwk = (await googleKeys()).find((k) => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey(
    "jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]
  );
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5", key, b64urlToBytes(parts[2]),
    new TextEncoder().encode(parts[0] + "." + parts[1])
  );
  if (!ok) return null;

  const now = Math.floor(Date.now() / 1000);
  if (!GOOGLE_ISSUERS.has(claims.iss)) return null;
  if (claims.aud !== clientId) return null;
  if (typeof claims.exp !== "number" || claims.exp < now - 60) return null;
  if (!claims.sub || !claims.email || claims.email_verified !== true) return null;
  return claims;
}

// ---- helpers ----

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}

function sessionCookie(value, maxAge) {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function getCookie(request, name) {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function b64urlToBytes(s) {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function b64urlToString(s) {
  return new TextDecoder().decode(b64urlToBytes(s));
}
