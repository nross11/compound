// Rest-over push alerts, client side. The server (push.js) holds the timer,
// because iOS pauses this page as soon as the phone locks.
//
// Push on iPhone only works from the Home Screen app (iOS 16.4+), and the
// permission prompt has to come straight from a tap, so we register the
// service worker and fetch the server key ahead of time.

let reg = null;
let serverKey = null;

export function pushSupported() {
  return typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

function isHomeScreenApp() {
  try {
    return window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  } catch (e) { return false; }
}

// Show the "alert me" button only where it can work and the user hasn't answered yet.
export function canAskForAlerts() {
  return pushSupported() && isHomeScreenApp() && !!reg && !!serverKey && Notification.permission === "default";
}

export function alertsOn() {
  return pushSupported() && Notification.permission === "granted";
}

export function initRestPush() {
  if (!pushSupported()) return;
  navigator.serviceWorker.register("/sw.js").then((r) => { reg = r; return navigator.serviceWorker.ready; }).then(async (r) => {
    reg = r;
    const res = await fetch("/api/push/key", { credentials: "same-origin" });
    if (!res.ok) return;
    serverKey = (await res.json()).key;
    // Re-send the subscription on each launch, in case it changed or the server dropped it.
    if (Notification.permission === "granted") {
      const sub = await reg.pushManager.getSubscription();
      if (sub) saveSubscription(sub);
    }
  }).catch(() => {});
}

// Call directly from a tap handler.
export function enableAlerts() {
  if (!reg || !serverKey) return Promise.resolve(false);
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(serverKey) })
    .then((sub) => saveSubscription(sub))
    .then(() => true)
    .catch(() => false);
}

function saveSubscription(sub) {
  return fetch("/api/push/subscribe", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(sub),
  }).catch(() => {});
}

// rest: { until } or null. Moves or cancels the server-side alarm.
let scheduled = false;
export function syncRestAlert(rest) {
  if (!alertsOn()) return;
  const left = rest ? rest.until - Date.now() : 0;
  if (left >= 1000) {
    scheduled = true;
    send("POST", { in: left });
  } else if (scheduled) {
    scheduled = false;
    send("DELETE");
  }
}

function send(method, body) {
  fetch("/api/rest", {
    method,
    credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    keepalive: true,
  }).catch(() => {});
}

function b64urlToBytes(s) {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
