/* NE Prints Billing – service worker. Lets Android install the app. It caches nothing:
 * pages load from the network, and offline shows a short note. API calls are not touched. */
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function (e) {
  if (e.request.mode !== 'navigate') return;
  // Always ask GitHub whether the page changed (it otherwise keeps an old copy for up to 10 minutes),
  // so a new version shows on the next reload.
  e.respondWith(fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' }).then(function (r) {
    return r.redirected ? Response.redirect(r.url, 302) : r;
  }).catch(function () {
    return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>Offline</title><body style="font-family:system-ui,sans-serif;background:#1f3b57;color:#fff;text-align:center;padding:60px 24px">' +
      '<h1 style="font-size:22px">You\'re offline</h1><p>NE Prints Billing needs an internet connection.</p>' +
      '<p><button onclick="location.reload()" style="font:600 16px system-ui;padding:12px 20px;border-radius:10px;border:0">Try again</button></p>',
      { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }));
});
