const CACHE = 'prolog-field-audit-v13-kpi-90d-30-active-days-20261223';

const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './config.js',
  './app.js',
  './data/seed.js',
  './manifest.webmanifest'
];

const NETWORK_FIRST_PATHS = new Set([
  '/',
  '/index.html',
  '/app.js',
  '/config.js',
  '/styles.css',
  '/data/seed.js',
  '/manifest.webmanifest'
]);

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(key => key !== CACHE).map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Supabase, CDN, dan semua host eksternal tidak boleh masuk cache aplikasi.
  if (url.origin !== self.location.origin) return;

  const isAppShell = request.mode === 'navigate' || NETWORK_FIRST_PATHS.has(url.pathname);

  if (isAppShell) {
    // Selalu ambil build terbaru saat online. Cache hanya menjadi fallback offline.
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const response = await fetch(new Request(request, { cache: 'no-store' }));
        if (response && response.ok) {
          await cache.put(request, response.clone());
        }
        return response;
      } catch (error) {
        const cached = await caches.match(request) || await caches.match('./index.html');
        if (cached) return cached;
        return new Response('Aplikasi sedang offline dan belum memiliki salinan lokal.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }
    })());
    return;
  }

  // Asset non-kritis tetap tersedia offline; asset aplikasi inti selalu network-first.
  event.respondWith(
    caches.match(request).then(cached => {
      if (cached) return cached;
      return fetch(request).then(response => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put(request, copy));
        }
        return response;
      });
    })
  );
});
