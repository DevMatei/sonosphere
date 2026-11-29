const CACHE = "sonosphere-offline-v1";
const OFFLINE = "/offline";
let latestLocaleRequest = 0;
let offlineWrite = Promise.resolve();

function queueOfflineWrite(write) {
  const pending = offlineWrite.then(write);
  offlineWrite = pending.catch(() => {});
  return pending;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      await queueOfflineWrite(async () => {
        const cache = await caches.open(CACHE);
        if (await cache.match(OFFLINE)) return;
        const response = await fetch(OFFLINE, { credentials: "omit", cache: "reload" });
        if (!response.ok) throw new Error("Offline page unavailable");
        await cache.put(OFFLINE, response);
      });
      await self.skipWaiting();
    })()
  );
});

// The page says which language the site is shown in, so the offline screen matches it.
self.addEventListener("message", (event) => {
  const lang = event.data && event.data.offlineLocale;
  if (typeof lang !== "string" || !/^[a-zA-Z-]{2,10}$/.test(lang)) return;
  const request = ++latestLocaleRequest;
  event.waitUntil(
    (async () => {
      const response = await fetch(`${OFFLINE}?lang=${lang}`, { credentials: "omit", cache: "reload" });
      if (!response.ok) return;
      await queueOfflineWrite(async () => {
        const cache = await caches.open(CACHE);
        if (request !== latestLocaleRequest) return;
        await cache.put(OFFLINE, response);
      });
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => key.startsWith("sonosphere-offline-") && key !== CACHE).map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || request.mode !== "navigate" || url.origin !== self.location.origin) return;
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname === "/2.0" ||
    url.pathname.startsWith("/2.0/") ||
    url.pathname.startsWith("/1/") ||
    url.pathname.startsWith("/relay/")
  )
    return;
  event.respondWith(
    (async () => {
      try {
        return await fetch(request, { cache: "no-store" });
      } catch {
        const cache = await caches.open(CACHE);
        return (await cache.match(OFFLINE)) || Response.error();
      }
    })()
  );
});
