// 一度開けば、次からは通信なしでも使えるようにする。
// VERSION と FILES は tools/build.mjs が埋める。
const VERSION = 'dev';
const FILES = [/* files */];
const CACHE = `pdf-note-${VERSION}`;

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('pdf-note-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const key = e.request.mode === 'navigate' ? './' : e.request;
    return (await c.match(key, { ignoreSearch: true })) ?? fetch(e.request);
  })());
});
