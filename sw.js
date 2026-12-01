// Compound service worker: only shows push notifications (rest over).
// No fetch handler and no caching, so it never changes how the app loads.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let msg = {};
  try { msg = event.data ? event.data.json() : {}; } catch (e) {}
  // iOS revokes push permission if a push doesn't show a notification, so always show one.
  event.waitUntil(self.registration.showNotification(msg.title || "Rest over", {
    body: msg.body || "Time for your next set.",
    tag: msg.tag || "rest",
    renotify: true,
    icon: "/icon-192.png",
    badge: "/icon-192.png",
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (wins.length) return wins[0].focus();
    return self.clients.openWindow("/");
  })());
});
