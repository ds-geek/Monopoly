/* Offline shell: same-origin files are served cache-first and refreshed in the background. AI calls are never cached. */
const CACHE = "boardroom-chaos-v2.5.0";
const SHELL = ["./", "index.html", "styles.css", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "icons/apple-touch-icon.png",
  "js/main.js", "js/app.js", "js/engine.js", "js/board.js", "js/rules.js", "js/ai.js", "js/clerk.js", "js/store.js", "js/native.js", "js/speech.js", "js/ui.js", "js/views.js", "js/sheets.js",
  "js/boardview.js", "js/live.js", "js/listener.js", "js/monitor.js", "js/narrate.js", "js/viewer.js", "js/remote.js", "js/cards.js", "js/language.js", "js/bot.js", "js/quips.js"];

self.addEventListener("install", event => {
  // Bypass the HTTP cache so a new version never installs yesterday's files.
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL.map(url => new Request(url, { cache: "reload" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  event.respondWith(caches.open(CACHE).then(async cache => {
    const cached = await cache.match(event.request, { ignoreSearch: true });
    const fresh = fetch(event.request).then(response => { if (response.ok) cache.put(event.request, response.clone()); return response; }).catch(() => cached);
    return cached || fresh;
  }));
});
