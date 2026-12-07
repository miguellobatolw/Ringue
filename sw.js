// Service worker mínimo: torna a app instalável e guarda uma cópia para quando estiver sem rede.
// Vai sempre à rede primeiro, por isso as atualizações do index.html aparecem logo.
const CACHE = 'ringue-v1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return; // Supabase e CDNs: não mexer
  e.respondWith(
    fetch(req)
      .then(res => { const copia = res.clone(); caches.open(CACHE).then(c => c.put(req, copia)); return res; })
      .catch(() => caches.match(req).then(r => r || caches.match('./')))
  );
});
