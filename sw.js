/* ECHOS — Service Worker
   Stratégie : réseau d'abord pour le code et les données API, cache d'abord pour les assets locaux. */
const VERSION = 'echos-tunisia-v12';
const SHELL_CACHE = VERSION + '-shell';
const IMAGE_CACHE = 'echos-remote-images-v12';
const MAX_REMOTE_IMAGES = 160;

const CORE = [
  './',
  './index.html',
  './admin/',
  './admin/index.html',
  './style.css',
  './app.js',
  './api/governorates.json',
  './api/monuments.json',
  './api/monument-images.json',
  './assets/hero-tunisia.svg',
  './manifest.webmanifest'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(cache => Promise.allSettled(CORE.map(url => cache.add(url))))
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== SHELL_CACHE && k !== IMAGE_CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function trimCache(name, max) {
  const cache = await caches.open(name);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) {
    await cache.delete(keys[i]);
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || request.headers.has('range')) return;

  if (url.hostname === 'upload.wikimedia.org') {
    event.respondWith(caches.open(IMAGE_CACHE).then(async cache => {
      const hit = await cache.match(request);
      if (hit) return hit;
      try {
        const res = await fetch(request);
        if (res.ok || res.type === 'opaque') {
          cache.put(request, res.clone());
          trimCache(IMAGE_CACHE, MAX_REMOTE_IMAGES);
        }
        return res;
      } catch {
        return Response.error();
      }
    }));
    return;
  }

  if (url.origin !== self.location.origin) return;

  if (url.pathname.includes('/assets/')) {
    event.respondWith(caches.match(request).then(hit => hit || fetch(request).then(res => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(SHELL_CACHE).then(c => c.put(request, copy));
      }
      return res;
    })));
    return;
  }

  event.respondWith(fetch(request).then(res => {
    if (res.ok) {
      const copy = res.clone();
      caches.open(SHELL_CACHE).then(c => c.put(request, copy));
    }
    return res;
  }).catch(async () => (await caches.match(request, { ignoreSearch: request.mode === 'navigate' }))
    || (request.mode === 'navigate' ? caches.match('./index.html') : Response.error())));
});
