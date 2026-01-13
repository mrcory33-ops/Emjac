// sw.js — best-effort cache (won't fail install on missing files)
const CACHE = "emjac-miniapp-v91"; // bump to force update

const ASSETS = [
  "/", "/index.html",
  "/app_v73.js",
  "/engineering_output.js",
  "/manifest.webmanifest",
  "/backdrop.jpg",
  "/emjac-logo.png",
  "/camera-button.png",
  "/icon-192.png",
  "/icon-512.png",
  "/favicon.png",
  "/favicon-16.png",
  "/favicon-32.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    for (const url of ASSETS) {
      try {
        const res = await fetch(url, { cache: "no-store" });
        if (res && res.ok) await cache.put(url, res.clone());
      } catch (e) {
        // ignore missing/offline assets
      }
    }
    self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.map(k => (k !== CACHE) ? caches.delete(k) : Promise.resolve()));
    self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // Only handle same-origin
  if (url.origin !== location.origin) return;

  // Network-first for HTML/JS/CSS so updates show quickly
  const isHTML = req.mode === "navigate" || (req.headers.get("accept") || "").includes("text/html");
  const isCode = url.pathname.endsWith(".js") || url.pathname.endsWith(".css");

  if (isHTML || isCode) {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req, { cache: "no-store" });
        const cache = await caches.open(CACHE);
        if (fresh && fresh.ok) cache.put(req, fresh.clone());
        return fresh;
      } catch (e) {
        const cached = await caches.match(req);
        return cached || Response.error();
      }
    })());
    return;
  }

  // Cache-first for everything else
  event.respondWith((async () => {
    const cached = await caches.match(req);
    if (cached) return cached;
    const fresh = await fetch(req);
    const cache = await caches.open(CACHE);
    if (fresh && fresh.ok) cache.put(req, fresh.clone());
    return fresh;
  })());
});
