// Loadscribe – service worker: funzionamento offline e multi-thread.
const VERSION = 'loadscribe-v12';
const SHELL = [
  './', './index.html', './style.css', './app.js', './worker.js', './exporters.js', './zip.js',
  './store.js', './models.js', './mp4audio.js', './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png',
  './icon-maskable-512.png', './apple-touch-icon.png',
];
// Librerie esterne: salvate al primo uso, poi lette dalla memoria del dispositivo.
const CDN = ['cdn.jsdelivr.net', 'cdnjs.cloudflare.com'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) {
      if (k.startsWith('loadscribe-') && k !== VERSION && k !== 'loadscribe-cdn') await caches.delete(k);
    }
    await self.clients.claim();
  })());
});

// Intestazioni che rendono la pagina "isolata": permettono al motore di usare più core del processore.
function isolate(resp) {
  if (!resp || resp.status === 0 || resp.type === 'opaque') return resp;
  const h = new Headers(resp.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Embedder-Policy', 'credentialless');
  return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers: h });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    // App: prima la versione salvata (veloce e offline), aggiornata in background.
    e.respondWith((async () => {
      const cache = await caches.open(VERSION);
      const cached = await cache.match(req, { ignoreSearch: true });
      const network = fetch(req).then((r) => {
        if (r.ok) cache.put(req, r.clone());
        return r;
      }).catch(() => null);
      const resp = cached || (await network) || (req.mode === 'navigate' ? await cache.match('./index.html') : null);
      return resp ? isolate(resp) : new Response('Offline', { status: 503 });
    })());
    return;
  }

  if (CDN.includes(url.hostname)) {
    e.respondWith((async () => {
      const cache = await caches.open('loadscribe-cdn');
      const cached = await cache.match(req);
      if (cached) return cached;
      const r = await fetch(req);
      if (r.ok && (r.type === 'cors' || r.type === 'basic')) cache.put(req, r.clone());
      return r;
    })());
  }
  // I modelli (Hugging Face) vengono salvati direttamente dal motore.
});
