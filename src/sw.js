const CACHE = "sonosphere-offline-v1";
const build = /* build asset manifest */ null;
const assets = new Set(build?.assets);
const ASSET_PREFIX = "sonosphere-assets-";
const ASSET_CACHE = `${ASSET_PREFIX}${build?.cacheVersion}`;
const IMAGE_PREFIX = "sonosphere-images-";
const IMAGE_CACHE = `${IMAGE_PREFIX}v1`;
const IMAGE_LIMIT = 80;
const IMAGE_BATCH_MS = 50;
const IMAGE_EXPIRES = "x-sonosphere-revalidate-after";
const IMAGE_MAX_FRESHNESS = 24 * 60 * 60 * 1000;
const OFFLINE = "/offline";
const OFFLINE_VERSION = "x-sonosphere-offline-version";
let latestLocale;
const localeUpdates = new Map();
let offlineWrite = Promise.resolve();

self.addEventListener("notificationclick", (event) => {
  const path = event.notification.data?.dmUrl;
  if (typeof path !== "string" || !/^\/messages\/(?:g\/)?\d+$/.test(path)) return;
  event.notification.close();
  event.waitUntil(
    (async () => {
      const url = new URL(path, self.location.origin).href;
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const existing = windows.find((client) => client.url === url);
      if (existing) await existing.focus();
      else await self.clients.openWindow(url);
    })()
  );
});

function queueOfflineWrite(write) {
  const pending = offlineWrite.then(write);
  offlineWrite = pending.catch(() => {});
  return pending;
}

function putOffline(cache, response) {
  const headers = new Headers(response.headers);
  if (build?.offlineVersion) headers.set(OFFLINE_VERSION, build.offlineVersion);
  return cache.put(OFFLINE, new Response(response.body, { headers }));
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      await queueOfflineWrite(async () => {
        const cache = await caches.open(CACHE);
        if (await cache.match(OFFLINE)) return;
        const response = await fetch(OFFLINE, { credentials: "omit", cache: "reload" });
        if (!response.ok) throw new Error("Offline page unavailable");
        await putOffline(cache, response);
      });
      await self.skipWaiting();
    })()
  );
});

// The page says which language the site is shown in, so the offline screen matches it.
self.addEventListener("message", (event) => {
  const lang = event.data && event.data.offlineLocale;
  if (typeof lang !== "string" || !/^[a-zA-Z-]{2,10}$/.test(lang)) return;
  latestLocale = lang;
  if (!localeUpdates.has(lang)) {
    const pending = queueOfflineWrite(async () => {
      if (lang !== latestLocale) return;
      const cache = await caches.open(CACHE);
      const hit = await cache.match(OFFLINE);
      if (
        build?.offlineVersion &&
        hit?.headers.get(OFFLINE_VERSION) === build.offlineVersion &&
        hit.headers.get("Content-Language") === lang
      )
        return;
      const response = await fetch(`${OFFLINE}?lang=${lang}`, { credentials: "omit", cache: "reload" });
      if (response.ok && lang === latestLocale) await putOffline(cache, response);
    })
      .catch(() => {})
      .finally(() => localeUpdates.delete(lang));
    localeUpdates.set(lang, pending);
  }
  event.waitUntil(localeUpdates.get(lang));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      await self.registration.navigationPreload?.enable().catch(() => {});
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter(
            (key) =>
              (key.startsWith("sonosphere-offline-") && key !== CACHE) ||
              (key.startsWith(ASSET_PREFIX) && key !== ASSET_CACHE) ||
              (key.startsWith(IMAGE_PREFIX) && key !== IMAGE_CACHE)
          )
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

function fetchPublic(url, cache = "default") {
  return fetch(url, { credentials: "omit", redirect: "error", cache });
}

function isPublicImmutable(response, encodingOnly = false) {
  const control =
    response.headers
      .get("Cache-Control")
      ?.toLowerCase()
      .split(/\s*,\s*/) ?? [];
  return (
    response.status === 200 &&
    !response.redirected &&
    (!response.headers.has("Vary") ||
      (encodingOnly && response.headers.get("Vary")?.trim().toLowerCase() === "accept-encoding")) &&
    control.includes("public") &&
    control.includes("immutable") &&
    !control.includes("private") &&
    !control.includes("no-store") &&
    !control.includes("no-cache")
  );
}

async function cacheAsset(event) {
  const request = event.request;
  try {
    const cache = await caches.open(ASSET_CACHE);
    const hit = await cache.match(request.url);
    if (hit) return hit;
    const response = await fetchPublic(request.url);
    if (!isPublicImmutable(response, true)) return fetch(request);
    event.waitUntil(cache.put(request.url, response.clone()).catch(() => {}));
    return response;
  } catch {
    return fetch(request);
  }
}

const imageQueue = new Map();
const imageRefreshing = new Set();
let imageFlush = null;
let imageOrder = null;

const imageExpired = (response) => {
  const expires = Number(response.headers.get(IMAGE_EXPIRES)) || 0;
  return expires <= Date.now();
};

function imageTtl(response) {
  const maxAge = /max-age=(\d+)/i.exec(response.headers.get("Cache-Control") || "");
  return maxAge ? Math.min(Number(maxAge[1]) * 1000, IMAGE_MAX_FRESHNESS) : IMAGE_MAX_FRESHNESS;
}

function stampedImage(response, expires) {
  const headers = new Headers(response.headers);
  headers.set(IMAGE_EXPIRES, String(Date.now() + expires));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function forgetImage(url) {
  if (!imageOrder) return;
  const at = imageOrder.indexOf(url);
  if (at >= 0) imageOrder.splice(at, 1);
}

async function pruneImages(cache) {
  imageOrder ??= (await cache.keys()).map((key) => key.url);
  const overflow = Math.max(0, imageOrder.length - IMAGE_LIMIT);
  if (overflow === 0) return;
  const removed = imageOrder.splice(0, overflow);
  await Promise.all(removed.map((url) => cache.delete(url)));
}

async function flushImages(cache) {
  try {
    await new Promise((resolve) => setTimeout(resolve, IMAGE_BATCH_MS));
    const batch = [...imageQueue];
    imageQueue.clear();
    await Promise.all(
      batch.map(([url, item]) => cache.put(url, stampedImage(item.response, item.expires)).catch(() => {}))
    );
    if (imageOrder) {
      for (const [url] of batch) {
        forgetImage(url);
        imageOrder.push(url);
      }
    }
    await pruneImages(cache);
  } catch {
  } finally {
    imageFlush = null;
    if (imageQueue.size) imageFlush = flushImages(cache);
  }
}

async function queueImage(cache, url, response, expires) {
  imageQueue.set(url, { response, expires });
  while (imageQueue.has(url)) {
    imageFlush ??= flushImages(cache);
    await imageFlush;
  }
}

async function refreshImage(cache, url) {
  if (imageRefreshing.has(url)) return;
  imageRefreshing.add(url);
  try {
    const response = await fetchPublic(url, "no-cache");
    if (response.status === 404 || response.status === 410) {
      await cache.delete(url);
      forgetImage(url);
      return;
    }
    if (!response.ok || !isPublicImmutable(response)) return;
    await queueImage(cache, url, response, imageTtl(response));
  } catch {
  } finally {
    imageRefreshing.delete(url);
  }
}

function serveImage(event) {
  const { request } = event;
  event.respondWith(
    (async () => {
      const cache = await caches.open(IMAGE_CACHE);
      const hit = await cache.match(request.url);
      if (hit) {
        forgetImage(request.url);
        imageOrder?.push(request.url);
        if (imageExpired(hit)) event.waitUntil(refreshImage(cache, request.url));
        return hit;
      }
      const response = await fetchPublic(request.url, "no-cache");
      if (response.ok && isPublicImmutable(response)) {
        event.waitUntil(queueImage(cache, request.url, response.clone(), imageTtl(response)));
      }
      return response;
    })()
  );
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (request.mode !== "navigate") {
    if (request.headers.has("Authorization") || request.headers.has("Range")) return;
    if (!url.search && assets.has(url.pathname)) {
      event.respondWith(cacheAsset(event));
    } else if (
      build &&
      request.destination === "image" &&
      /^\/api\/image\/[a-f0-9]{32}$/.test(url.pathname) &&
      (!url.search || url.search === "?s=small")
    ) {
      serveImage(event);
    }
    return;
  }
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
        const preload = await event.preloadResponse?.catch(() => undefined);
        return preload ?? (await fetch(request, { cache: "no-store" }));
      } catch {
        const cache = await caches.open(CACHE);
        return (await cache.match(OFFLINE)) || Response.error();
      }
    })()
  );
});
