// Slipstream root service worker: retires the service worker that the F1Dash-era app
// registered at this scope, so visitors who had it installed get the new landing page
// instead of a stale cached app shell. It has no fetch handler and unregisters itself.
// The classic app registers its own worker at /classic/sw.js (cache prefix "slipstream-classic-").
self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    // F1Dash (same github.io origin) shares the old cache name, so delete only entries that
    // belong to this site's scope and leave F1Dash's cached files alone.
    const scope = new URL(self.registration.scope);
    const mine = (url) => {
      const u = new URL(url);
      return u.origin === scope.origin && u.pathname.startsWith(scope.pathname)
        && !u.pathname.startsWith(scope.pathname + "classic/");
    };
    for (const name of await caches.keys()) {
      if (name.startsWith("slipstream-classic-")) continue;
      const cache = await caches.open(name);
      for (const req of await cache.keys()) if (mine(req.url)) await cache.delete(req);
    }
    await self.registration.unregister();
    const clients = await self.clients.matchAll({ type: "window" });
    for (const c of clients) { try { await c.navigate(c.url); } catch { /* ignore */ } }
  })());
});
