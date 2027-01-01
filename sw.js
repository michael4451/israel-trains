// Works offline. Each version is saved complete, and only then replaces the previous one, so files of two versions never mix.
// To publish a change: raise VERSION here and the ?v= numbers in index.html.
const VERSION = 14, CACHE = 'israel-trains-v' + VERSION;
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'plan.js', 'data/data.json', 'data/map.json', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-512.png'];
async function save() {
  const c = await caches.open(CACHE);
  const all = await Promise.all(FILES.map(async f => { const r = await fetch(f + '?v=' + VERSION, { cache: 'reload' }); if (!r.ok) throw Error(f + ' ' + r.status); return [f, r] }));
  await Promise.all(all.map(([f, r]) => c.put(f, r)));
}
self.addEventListener('install', e => e.waitUntil(save().then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('israel-trains-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true })).then(hit => hit || fetch(e.request)));
});
