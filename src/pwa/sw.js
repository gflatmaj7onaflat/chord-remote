// Chord Feature service worker.
// Lets the installed app start when the local server isn't running: files come from the network when
// they can (so a running server delivers updates) and from this cache when they can't.
const CACHE = 'chord-remote-__VERSION__';
const FILES = ['./', './index.html', './app.css', './app.js', './vendor/SignalsmithStretch.js', './manifest.webmanifest',
  './icon-192.png', './icon-512.png', './icon-maskable-512.png', './fonts/archivo-latin-wdth-normal.woff2', './fonts/PPKyoto-Medium.otf',
  ...['tuner', 'tuner-down', 'looper', 'looper-down', 'looper-led-violet', 'looper-led-red'].map((f) => `./pedals/${f}.webp`)];
const SCOPE = new URL('./', self.location).pathname;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    if (!url.pathname.startsWith(SCOPE)) return; // another project on this port: not ours to touch
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (!res.ok) throw new Error('HTTP ' + res.status); // e.g. a different server on this port
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
          return res;
        })
        .catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || caches.match('./index.html')))
    );
    return;
  }
});
