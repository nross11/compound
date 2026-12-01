// Rest-over push notifications.
//
// When a set is logged, the Train screen asks the server to ping the phone
// when the rest ends (POST /api/rest). The page itself can't do this: iOS
// pauses it once the phone locks. A Durable Object per user holds one alarm;
// when it fires we send a Web Push to every device the user turned alerts on
// for. Skip / ±15 / leaving the workout cancel or move the alarm.
//
// Web Push is done by hand with WebCrypto: VAPID (RFC 8292) to identify us to
// the push service, and aes128gcm (RFC 8291) to encrypt the message. The VAPID
// key pair is made on first use and kept in D1, so there is no secret to set.

import { DurableObject } from "cloudflare:workers";

const VAPID_SUBJECT = "https://compound.nross11.workers.dev";
const MAX_REST_MS = 15 * 60 * 1000;
const MAX_SUBS_PER_USER = 5;
const LATE_LIMIT_MS = 60 * 1000; // an alert more than a minute late is noise
// Only real browser push services; never let a client make us POST elsewhere.
const PUSH_HOSTS = [/^web\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];

let tablesReady = null;
function ensureTables(env) {
  tablesReady ||= env.DB.batch([
    env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, user_id TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at INTEGER NOT NULL)"
    ),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS push_subs_user ON push_subs(user_id)"),
    env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS push_vapid (id INTEGER PRIMARY KEY CHECK (id = 1), public_key TEXT NOT NULL, private_jwk TEXT NOT NULL)"
    ),
  ]).catch((e) => { tablesReady = null; throw e; });
  return tablesReady;
}

// ---------- API (called from worker.js once the user is signed in) ----------

export async function handlePushApi(request, env, url, user) {
  const { pathname } = url;
  const method = request.method;

  if (pathname === "/api/push/key" && method === "GET") {
    const keys = await vapidKeys(env);
    return json({ key: keys.publicKey });
  }

  if (pathname === "/api/push/subscribe" && method === "POST") {
    const body = await request.json().catch(() => null);
    const sub = cleanSubscription(body);
    if (!sub) return json({ error: "bad_request" }, 400);
    await ensureTables(env);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO push_subs (endpoint, user_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth"
      ).bind(sub.endpoint, user.id, sub.p256dh, sub.auth, Date.now()),
      // Keep the newest few devices per user.
      env.DB.prepare(
        "DELETE FROM push_subs WHERE user_id = ? AND endpoint NOT IN (SELECT endpoint FROM push_subs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?)"
      ).bind(user.id, user.id, MAX_SUBS_PER_USER),
    ]);
    return json({ ok: true });
  }

  if (pathname === "/api/rest" && method === "POST") {
    const body = await request.json().catch(() => null);
    const ms = Number(body && body.in);
    if (!Number.isFinite(ms) || ms < 1000 || ms > MAX_REST_MS) return json({ error: "bad_request" }, 400);
    await restAlarm(env, user).schedule(user.id, Date.now() + ms);
    return json({ ok: true });
  }

  if (pathname === "/api/rest" && method === "DELETE") {
    await restAlarm(env, user).cancel();
    return json({ ok: true });
  }

  return null;
}

function restAlarm(env, user) {
  return env.REST_ALARM.get(env.REST_ALARM.idFromName(user.id));
}

function cleanSubscription(body) {
  if (!body || typeof body.endpoint !== "string" || !body.keys) return null;
  let u;
  try { u = new URL(body.endpoint); } catch { return null; }
  if (u.protocol !== "https:" || !PUSH_HOSTS.some((re) => re.test(u.hostname))) return null;
  const { p256dh, auth } = body.keys;
  if (typeof p256dh !== "string" || typeof auth !== "string") return null;
  try {
    if (b64urlDecode(p256dh).length !== 65 || b64urlDecode(auth).length !== 16) return null;
  } catch { return null; }
  return { endpoint: body.endpoint, p256dh, auth };
}

// ---------- the per-user alarm ----------

export class RestAlarm extends DurableObject {
  async schedule(userId, at) {
    await this.ctx.storage.put({ user: userId, at });
    await this.ctx.storage.setAlarm(at);
  }

  async cancel() {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.delete("at");
  }

  async alarm() {
    const { user, at } = Object.fromEntries(await this.ctx.storage.get(["user", "at"]));
    await this.ctx.storage.delete("at");
    if (!user || !at || Date.now() - at > LATE_LIMIT_MS) return;
    // Never throw: a failed alarm is retried, and a late "rest over" is worse than none.
    try {
      await sendToUser(this.env, user, { title: "Rest over", body: "Time for your next set.", tag: "rest" });
    } catch (e) {
      console.error("rest push failed", e);
    }
  }
}

export async function sendToUser(env, userId, message) {
  await ensureTables(env);
  const { results } = await env.DB.prepare("SELECT endpoint, p256dh, auth FROM push_subs WHERE user_id = ?").bind(userId).all();
  if (!results.length) return;
  const keys = await vapidKeys(env);
  const payload = new TextEncoder().encode(JSON.stringify(message));
  await Promise.all(results.map(async (sub) => {
    const res = await sendPush(sub, payload, keys).catch((e) => { console.error("push error", e); return null; });
    if (res && (res.status === 404 || res.status === 410)) {
      await env.DB.prepare("DELETE FROM push_subs WHERE endpoint = ?").bind(sub.endpoint).run();
    } else if (res && !res.ok) {
      console.error("push rejected", res.status, await res.text().catch(() => ""));
    }
  }));
}

// ---------- Web Push ----------

let vapidCache = null;
async function vapidKeys(env) {
  if (vapidCache) return vapidCache;
  await ensureTables(env);
  let row = await env.DB.prepare("SELECT public_key, private_jwk FROM push_vapid WHERE id = 1").first();
  if (!row) {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const publicKey = b64urlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
    const privateJwk = JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey));
    // Two first requests at once: the second insert is ignored and both read the winner.
    await env.DB.prepare("INSERT OR IGNORE INTO push_vapid (id, public_key, private_jwk) VALUES (1, ?, ?)").bind(publicKey, privateJwk).run();
    row = await env.DB.prepare("SELECT public_key, private_jwk FROM push_vapid WHERE id = 1").first();
  }
  const privateKey = await crypto.subtle.importKey("jwk", JSON.parse(row.private_jwk), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  vapidCache = { publicKey: row.public_key, privateKey };
  return vapidCache;
}

async function vapidHeader(endpoint, keys) {
  const enc = (o) => b64urlEncode(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = enc({ typ: "JWT", alg: "ES256" }) + "." +
    enc({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: VAPID_SUBJECT });
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys.privateKey, new TextEncoder().encode(unsigned));
  return `vapid t=${unsigned}.${b64urlEncode(new Uint8Array(sig))}, k=${keys.publicKey}`;
}

export async function sendPush(sub, payload, keys) {
  const body = await encryptPayload(payload, b64urlDecode(sub.p256dh), b64urlDecode(sub.auth));
  return fetch(sub.endpoint, {
    method: "POST",
    headers: {
      Authorization: await vapidHeader(sub.endpoint, keys),
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: "60",
      Urgency: "high",
    },
    body,
  });
}

// RFC 8291 aes128gcm, single record.
export async function encryptPayload(plaintext, uaPublic, authSecret, _fixed) {
  const asPair = _fixed?.asPair || await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", asPair.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, asPair.privateKey, 256));

  const ikm = await hkdf(authSecret, shared, concat(utf8("WebPush: info\0"), uaPublic, asPublic), 32);
  const salt = _fixed?.salt || crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, utf8("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, utf8("Content-Encoding: nonce\0"), 12);

  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const padded = concat(plaintext, new Uint8Array([2])); // 0x02 = last record
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, padded));

  const header = new Uint8Array(16 + 4 + 1 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, cipher);
}

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

// ---------- helpers ----------

function utf8(s) { return new TextEncoder().encode(s); }
function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}
function b64urlEncode(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(s) {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
