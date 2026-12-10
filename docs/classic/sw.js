const CACHE_PREFIX = "slipstream-classic-";
const CACHE = CACHE_PREFIX + "v1";
const PRECACHE = [
  "./",
  "./index.html",
  "./privacy.html",
  "./terms.html",
  "./legal.css",
  "./styles.css",
  "./auth.css",
  "./app.js",
  "./timingboard.js",
  "./trackview.js",
  "./glscene.js",
  "./doppler.js",
  "./live.js",
  "./offair.js",
  "./auth.js",
  "./chat.js",
  "./chat.css",
  "./music.js",
  "./music.css",
  "./streamer.js",
  "./streamer.css",
  "./game.css",
  "./game.js",
  "./game-engine.js",
  "./race-sim.js",
  "./twitch.js",
  "./twitch-hub.js",
  "./chat-drawer.js",
  "./chat-drawer.css",
  "./bridge.js",
  "./fx.js",
  "./holocar.js",
  "./turns.js",
  "./carlabels.js",
  "./prefs.js",
  "./playlist.js",
  "./queue.js",
  "./tracks.js",
  "./quality.js",
  "./music/playlist.json",
  "./standings.js",
  "./data/live_photos.json",
  "./data/weather.json",
  "./data/silverstone_scenery.json",
  "./data/yas_marina_scenery.json",
  "./data/circuits.json",
  "./data/drivers_meta.json",
  "./fonts/SairaCondensed-600.woff2",
  "./fonts/SairaCondensed-700.woff2",
  "./fonts/SairaCondensed-800.woff2",
  "./fonts/Saira-800.woff2",
  "./img/drivers/1.webp",
  "./img/drivers/2.webp",
  "./img/drivers/3.webp",
  "./img/drivers/4.webp",
  "./img/drivers/10.webp",
  "./img/drivers/11.webp",
  "./img/drivers/14.webp",
  "./img/drivers/16.webp",
  "./img/drivers/18.webp",
  "./img/drivers/20.webp",
  "./img/drivers/22.webp",
  "./img/drivers/23.webp",
  "./img/drivers/24.webp",
  "./img/drivers/27.webp",
  "./img/drivers/31.webp",
  "./img/drivers/44.webp",
  "./img/drivers/55.webp",
  "./img/drivers/63.webp",
  "./img/drivers/77.webp",
  "./img/drivers/81.webp",
  "./img/drivers/live/ALEALB01.webp",
  "./img/drivers/live/ANDANT01.webp",
  "./img/drivers/live/ARVLIN01.webp",
  "./img/drivers/live/AYUIWA01.webp",
  "./img/drivers/live/CARSAI01.webp",
  "./img/drivers/live/CHALEC01.webp",
  "./img/drivers/live/FERALO01.webp",
  "./img/drivers/live/FRACOL01.webp",
  "./img/drivers/live/FREVES01.webp",
  "./img/drivers/live/GABBOR01.webp",
  "./img/drivers/live/GEORUS01.webp",
  "./img/drivers/live/ISAHAD01.webp",
  "./img/drivers/live/JAKCRA01.webp",
  "./img/drivers/live/LANNOR01.webp",
  "./img/drivers/live/LANSTR01.webp",
  "./img/drivers/live/LEWHAM01.webp",
  "./img/drivers/live/LIALAW01.webp",
  "./img/drivers/live/MAXVER01.webp",
  "./img/drivers/live/NICHUL01.webp",
  "./img/drivers/live/OLIBEA01.webp",
  "./img/drivers/live/OSCPIA01.webp",
  "./img/drivers/live/PIEGAS01.webp",
  "./img/drivers/live/RAFCAM01.webp",
  "./img/drivers/live/SERPER01.webp",
  "./img/drivers/live/STOVAN01.webp",
  "./img/drivers/live/VALBOT01.webp",
  "./manifest.webmanifest",
  "./img/logo.webp",
  "./img/logo.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-512-maskable.png",
  "./icons/apple-touch-icon.png",
  "./icons/favicon-32.png",
  "./icons/favicon-16.png",
  "./icons/favicon.ico",
  "./wasm/f1dash_core.js",
  "./wasm/f1dash_core_bg.wasm"
];

self.addEventListener("install", (e) => {
  // Precache only; stay in "waiting" until the page asks us to take over, so a
  // running session is never replaced until the user taps Refresh / the update prompt.
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)));
});
self.addEventListener("message", (e) => {
  if (e.data === "skipWaiting" || e.data?.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

const STANDINGS_TTL = 6 * 3600e3;
const STANDINGS_MAX_STALE = 7 * 24 * 3600e3;
function isStandingsReq(url) {
  if (url.hostname === "api.jolpi.ca" && url.pathname.includes("/ergast/f1/")) return true;
  if (url.hostname === "f1dash-live.timothymccaslin.workers.dev" && url.pathname === "/standings") return true;
  return false;
}
function cachedAge(res) {
  const t = Date.parse(res.headers.get("x-f1dash-cached") || res.headers.get("date") || 0);
  return Number.isFinite(t) ? Date.now() - t : STANDINGS_MAX_STALE;
}
function stamp(res) {
  const h = new Headers(res.headers);
  h.set("x-f1dash-cached", new Date().toISOString());
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}
function standingsResponse(req) {
  return caches.open(CACHE).then((c) => c.match(req).then((cached) => {
    const fresh = fetch(req).then((res) => {
      if (res && res.ok) {
        const copy = stamp(res.clone());
        c.put(req, copy);
      }
      return res;
    }).catch(() => cached);
    if (!cached) return fresh;
    const age = cachedAge(cached);
    if (age < STANDINGS_TTL) return cached;
    if (age < STANDINGS_MAX_STALE) { fresh.catch(() => {}); return cached; }
    return fresh.then((res) => res || cached);
  }));
}

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  if (isStandingsReq(url)) {
    e.respondWith(standingsResponse(e.request));
    return;
  }
  if (url.origin !== location.origin) return;
  // the off-air replay manifest changes whenever a new session is packed: network first, cache when offline
  if (url.pathname.endsWith("/data/latest_session.json") || url.pathname.endsWith("/data/packs/index.json")) {
    e.respondWith(fetch(e.request).then((res) => {
      if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request)));
    return;
  }
  // App shell: cache-first. Data packs: stale-while-revalidate.
  e.respondWith(
    caches.match(e.request).then((cached) => {
      const fetchPromise = fetch(e.request)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(e.request, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || fetchPromise;
    })
  );
});
