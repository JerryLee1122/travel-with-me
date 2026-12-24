// 程式與文字：網路優先，逾時或離線時用快取。圖片：快取優先，看過就能離線看。
const SHELL_CACHE = 'twm-shell-v7';
const IMAGE_CACHE = 'twm-images-v2'; // 與 js/app.js 相同
const SHELL = [
  './', 'css/style.css', 'js/app.js', 'js/auth.js', 'js/backoffice.js', 'js/core.js', 'js/firebase-config.js', 'js/store.js', 'js/speech.js', 'js/trip-store.js', 'js/trips.js', 'js/ui.js', 'js/viewer.js',
  'data/index.json', 'data/credits.json', 'manifest.webmanifest', 'icons/icon-192.png',
];
const NETWORK_TIMEOUT_MS = 3000;

// 旅程與景點資料的清單寫在 data/index.json，第一次造訪就全部存好。
async function cacheShell() {
  const cache = await caches.open(SHELL_CACHE);
  await cache.addAll(SHELL);
  const index = await (await cache.match('data/index.json')).json();
  await cache.addAll(Object.entries(index).flatMap(([folder, ids]) => ids.map((id) => `data/${folder}/${id}.json`)));
}

self.addEventListener('install', (e) => {
  e.waitUntil(cacheShell().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  const keep = [SHELL_CACHE, IMAGE_CACHE];
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith('twm-') && !keep.includes(k)).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

async function imageFirst(request) {
  const cache = await caches.open(IMAGE_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

async function networkFirst(request) {
  const cache = await caches.open(SHELL_CACHE);
  const network = fetch(request).then(async (response) => {
    if (response.ok) await cache.put(request, response.clone());
    return response;
  });
  const timeout = new Promise((_, reject) => setTimeout(reject, NETWORK_TIMEOUT_MS));
  try {
    return await Promise.race([network, timeout]);
  } catch {
    return (await cache.match(request, { ignoreSearch: true })) || network;
  }
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(url.pathname.includes('/images/') ? imageFirst(e.request) : networkFirst(e.request));
});
