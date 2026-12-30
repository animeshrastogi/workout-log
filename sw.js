"use strict";

// Change the number whenever any file below changes. Otherwise installed apps
// keep using the old files.
const CACHE_PREFIX = "workout-log-";
const CACHE = CACHE_PREFIX + "v12";
const FILES = [
  "index.html", "style.css", "app.js", "manifest.json", "icon.png"
];

// Fetches past the browser's own cache, so a new version never stores old
// files. If any file fails, the version already installed stays in use.
self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(FILES.map(file => new Request(file, { cache: "reload" })));
    await self.skipWaiting();
  })());
});

// Other sites on the same host share this cache storage, so only old caches of
// this app are deleted.
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter(name => name.startsWith(CACHE_PREFIX) && name !== CACHE)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

// Answers from the cache first, so the app opens the same way offline.
self.addEventListener("fetch", event => {
  const { request } = event;
  if (request.method !== "GET") return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(
      request.mode === "navigate" ? "index.html" : request);
    return cached || fetch(request);
  })());
});
