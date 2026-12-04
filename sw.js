// Edgewood Volunteer Sites: caches the app launcher (/applauncher/) so the app opens offline. The Hub and SOS Crew are separate sites and aren't cached here.
const CACHE = 'nick-ely-v15';
const FILES = ['/applauncher/', '/applauncher/index.html', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png', '/favicon-32.png', '/qr/hub.svg', '/qr/hub-plusone.svg', '/qr/sos.svg'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== CACHE).map(x => caches.delete(x))))); self.clients.claim(); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;   // only this site
  if (u.pathname.startsWith('/media/')) return;                              // videos stream straight from the network
  e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(CACHE).then(x => x.put(e.request, c)); return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('/applauncher/'))));
});
