// Potato's service worker. Its one job is notifications (issue 369): it shows a pushed message and opens the app when
// one is tapped. Newer iPhones show the message by themselves, from the same fields.
//
// It must never handle `fetch`: a reload has to be all it takes to get a new version of the app (CLAUDE.md, "What's
// new and the refresh prompt").

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let message = {};
  try {
    message = event.data.json().notification ?? {};
  } catch {
    // Falls through to the plain words below. A push that shows nothing makes the browser drop the subscription.
  }
  event.waitUntil(
    self.registration.showNotification(message.title || "Something new on Potato", {
      body: message.body,
      tag: message.tag,
      icon: "/icons/icon-192.png",
      data: { navigate: message.navigate },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(open(event.notification.data?.navigate));
});

async function open(target) {
  const url = new URL(target || "/", self.location.origin);
  // Only ever a screen of the app.
  const href = url.origin === self.location.origin ? url.href : self.location.origin;
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const client of windows) {
    try {
      await client.focus();
      await client.navigate(href);
      return;
    } catch {
      // This one can't be moved (it is closing, or not this worker's yet): try the next, or open a new one.
    }
  }
  await self.clients.openWindow(href);
}
