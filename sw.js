/* ECHOS — service worker.
   Stratégie : réseau d'abord pour le code et les données (les mises à jour apparaissent tout de suite),
   cache d'abord pour les images. Augmentez VERSION quand vous ajoutez des fichiers à pré-mettre en cache. */
const VERSION = 'echos-tunisia-v10';
const SHELL_CACHE = VERSION + '-shell';
const IMAGE_CACHE = 'echos-remote-images-v1'; // photos Wikimedia : conservées d'une version à l'autre
const MAX_REMOTE_IMAGES = 160;
const CORE = ["./", "./index.html", "./style.css", "./app.js", "./api/governorates.json", "./api/monuments.json", "./api/monument-images.json", "./assets/hero-tunisia.svg", "./manifest.webmanifest"];
const MONUMENT_SVGS = ["./assets/monuments/ariana-abdellia.svg", "./assets/monuments/ariana-ichkeul.svg", "./assets/monuments/beja-dougga.svg", "./assets/monuments/beja-testour.svg", "./assets/monuments/benarous-bou-kornine.svg", "./assets/monuments/benarous-utica.svg", "./assets/monuments/bizerte-ichkeul.svg", "./assets/monuments/bizerte-vieuxport.svg", "./assets/monuments/gabes-jara.svg", "./assets/monuments/gabes-matmata.svg", "./assets/monuments/gafsa-bassins.svg", "./assets/monuments/gafsa-moulares.svg", "./assets/monuments/jendouba-bulla.svg", "./assets/monuments/jendouba-chemtou.svg", "./assets/monuments/kairouan-aghla.svg", "./assets/monuments/kairouan-mosque.svg", "./assets/monuments/kasserine-haidra.svg", "./assets/monuments/kasserine-sbeitla.svg", "./assets/monuments/kebili-douz.svg", "./assets/monuments/kebili-sabria.svg", "./assets/monuments/kef-kasbah.svg", "./assets/monuments/kef-sidi.svg", "./assets/monuments/mahdia-borj.svg", "./assets/monuments/mahdia-skifa.svg", "./assets/monuments/manouba-djebba.svg", "./assets/monuments/manouba-sidi-thabet.svg", "./assets/monuments/medenine-ghriba.svg", "./assets/monuments/medenine-houmt.svg", "./assets/monuments/monastir-bourguiba.svg", "./assets/monuments/monastir-ribat.svg", "./assets/monuments/nabeul-hammamet.svg", "./assets/monuments/nabeul-kelibia.svg", "./assets/monuments/sfax-kerkennah.svg", "./assets/monuments/sfax-medina.svg", "./assets/monuments/sidibouzid-meknassy.svg", "./assets/monuments/sidibouzid-regueb.svg", "./assets/monuments/siliana-maktar.svg", "./assets/monuments/siliana-zama.svg", "./assets/monuments/sousse-medina.svg", "./assets/monuments/sousse-ribat.svg", "./assets/monuments/tataouine-chenini.svg", "./assets/monuments/tataouine-ksar.svg", "./assets/monuments/tozeur-chebika.svg", "./assets/monuments/tozeur-ouled.svg", "./assets/monuments/tunis-bardo.svg", "./assets/monuments/tunis-medina.svg", "./assets/monuments/zaghouan-temple.svg", "./assets/monuments/zaghouan-thuburbo.svg"];

self.addEventListener('install', event => {
  // addAll() échoue en bloc si un seul fichier manque ; on ajoute donc chaque fichier séparément.
  event.waitUntil(caches.open(SHELL_CACHE).then(cache => Promise.allSettled([...CORE, ...MONUMENT_SVGS].map(url => cache.add(url)))));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== SHELL_CACHE && k !== IMAGE_CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

async function trimCache(name, max) {
  const cache = await caches.open(name), keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}

self.addEventListener('fetch', event => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== 'GET' || request.headers.has('range')) return;

  // Photos Wikimedia (hors-ligne après la première visite).
  if (url.hostname === 'upload.wikimedia.org') {
    event.respondWith(caches.open(IMAGE_CACHE).then(async cache => {
      const hit = await cache.match(request); if (hit) return hit;
      try {
        const res = await fetch(request);
        if (res.ok || res.type === 'opaque') { cache.put(request, res.clone()); trimCache(IMAGE_CACHE, MAX_REMOTE_IMAGES); }
        return res;
      } catch (err) { return Response.error(); }
    }));
    return;
  }
  if (url.origin !== self.location.origin) return;

  // Illustrations et photos locales : cache d'abord.
  if (url.pathname.includes('/assets/')) {
    event.respondWith(caches.match(request).then(hit => hit || fetch(request).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(SHELL_CACHE).then(c => c.put(request, copy)); }
      return res;
    })));
    return;
  }

  // Pages, scripts, styles et API JSON : réseau d'abord, cache en secours.
  event.respondWith(fetch(request).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(SHELL_CACHE).then(c => c.put(request, copy)); }
    return res;
  }).catch(async () => (await caches.match(request, { ignoreSearch: request.mode === 'navigate' }))
    || (request.mode === 'navigate' ? caches.match('./index.html') : Response.error())));
});
