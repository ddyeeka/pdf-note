// 一度開けば、次からは通信なしでも使えるようにする。
// SETS は tools/build.mjs が埋める。{ キャッシュ名: [[ファイル, 中身のハッシュ], ...] }
// ライブラリ（vendor）は別にして、アプリだけの更新では取り直さない。
const SETS = {/* sets */};
const NAMES = Object.keys(SETS);
const PARALLEL = 6;
const TRIES = 4;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function save(cache, [file, integrity]) {
  if (await cache.match(file)) return; // 前回途中まで保存できていた分
  for (let n = 1; ; n++) {
    try {
      const res = await fetch(new Request(file, { cache: 'reload', integrity }));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await cache.put(file, res);
      return;
    } catch (e) {
      if (n === TRIES) throw new Error(`${file} を保存できません: ${e.message}`);
      await wait(500 * 2 ** n);
    }
  }
}

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const jobs = [];
    for (const name of NAMES) {
      const cache = await caches.open(name);
      for (const entry of SETS[name]) jobs.push(() => save(cache, entry));
    }
    // 1つ失敗しても残りは保存し、次に開いたときは足りない分だけ取りに行く
    const errors = [];
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      for (let job; (job = jobs.shift());) await job().catch((err) => errors.push(err));
    }));
    if (errors.length) { console.error(...errors); throw errors[0]; }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('pdf-note-') && !NAMES.includes(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const key = e.request.mode === 'navigate' ? './' : e.request;
    for (const name of NAMES) {
      const hit = await (await caches.open(name)).match(key, { ignoreSearch: true });
      if (hit) return hit;
    }
    return fetch(e.request);
  })());
});
