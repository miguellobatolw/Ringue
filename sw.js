// Service worker do Ringue.
// - Vai sempre à rede primeiro (ficheiros do próprio site), por isso as atualizações aparecem logo.
// - Guarda uma cópia (só respostas válidas) para quando estiver sem rede.
// - NOVO: guarda também a biblioteca do Supabase e as fontes (CDN), para a app arrancar sem rede.
// - Notificações push com leitura segura (não falha se o conteúdo não for JSON).
// Para forçar a limpeza do cache em todos os aparelhos, sobe o número de CACHE.
const CACHE = 'ringue-v8';
const CACHE_CTX = 'ringue-push-ctx'; // guarda os dados para religar as notificações com a app fechada
const BASE = ['./', 'manifest.json', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];

// Recursos externos de que a app precisa para arrancar (têm de coincidir com o index.html)
const EXTERNOS_HOSTS = ['cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];
const EXTERNOS_BASE = [
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js',
  'https://fonts.googleapis.com/css2?family=Bebas+Neue&family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@500;700&display=swap'
];

// É uma página da própria app? (admin.html, landing.html, etc. não são)
const eApp = (endereco) => {
  const base = new URL(self.registration.scope).pathname;
  const p = new URL(endereco).pathname;
  return p === base || p === base + 'index.html';
};

// Aceita respostas normais e "opacas" (scripts/CSS de outro domínio sem CORS)
const guardavel = (res) => res && (res.ok || res.type === 'opaque');

self.addEventListener('install', (e) => {
  // Pré-guarda o essencial; se um ficheiro faltar (ex.: um ícone), não bloqueia a instalação.
  e.waitUntil(
    caches.open(CACHE)
      .then(c => Promise.all([
        ...BASE.map(u => c.add(u).catch(() => {})),
        ...EXTERNOS_BASE.map(u =>
          fetch(new Request(u, { mode: 'no-cors' }))
            .then(r => guardavel(r) ? c.put(u, r) : null)
            .catch(() => {}))
      ]))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(ks.filter(k => k.startsWith('ringue-') && k !== CACHE && k !== CACHE_CTX).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // CDN e fontes: da cache primeiro (são versões fixas), e atualiza em segundo plano
  if (url.origin !== self.location.origin) {
    if (!EXTERNOS_HOSTS.includes(url.hostname)) return; // Supabase (API) e o resto: não mexer
    e.respondWith(
      caches.match(req).then(emCache => {
        const rede = fetch(req).then(res => {
          if (guardavel(res)) {
            const copia = res.clone();
            caches.open(CACHE).then(c => c.put(req, copia)).catch(() => {});
          }
          return res;
        });
        if (emCache) { rede.catch(() => {}); return emCache; }
        return rede;
      })
    );
    return;
  }

  const navegacao = req.mode === 'navigate';
  // Todas as aberturas da app (incluindo links de sócio com ?g=...&s=...) usam a mesma cópia './'.
  // As outras páginas têm cada uma a sua cópia, para não substituírem a da app.
  const chave = !navegacao ? req : eApp(req.url) ? './' : url.origin + url.pathname;

  e.respondWith(
    fetch(req, { cache: 'no-cache' })   // revalida sempre (evita ficar com uma versão antiga em cache)
      .then(res => {
        if (res && res.ok) {                       // não guarda erros (404, 500...)
          const copia = res.clone();
          caches.open(CACHE).then(c => c.put(chave, copia)).catch(() => {});
        }
        return res;
      })
      .catch(() =>
        caches.match(chave, { ignoreSearch: navegacao })
          .then(r => r || new Response('Sem ligação. Tenta de novo quando tiveres internet.', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' }
          }))
      )
  );
});

async function lerContexto(){
  try{
    const c = await caches.open(CACHE_CTX);
    const r = await c.match('ctx');
    return r ? await r.json() : null;
  }catch(_){ return null; }
}
function chaveParaBytes(b64){
  const pad = '='.repeat((4 - b64.length % 4) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    let d = {};
    if (e.data) {
      try { d = e.data.json(); }
      catch (_) { d = { texto: e.data.text() }; }   // texto simples também funciona
    }
    const ctx = await lerContexto();
    // Sem link na notificação: o sócio abre direto o seu portal (conversa)
    const url = d.url || (ctx && ctx.url) || './';
    await self.registration.showNotification(d.titulo || d.title || 'Ringue', {
      body: d.texto || d.body || '',
      icon: 'icon-192.png',
      badge: 'icon-192.png',
      tag: d.tag || undefined,
      renotify: !!d.tag,
      data: { url }
    });
  })());
});

// O telemóvel renovou/invalidou a subscrição (acontece com a app fechada): cria outra e, no caso do sócio, regista-a logo
self.addEventListener('pushsubscriptionchange', (e) => {
  e.waitUntil((async () => {
    const ctx = await lerContexto();
    let sub = e.newSubscription || null;
    if (!sub && ctx && ctx.vapid) {
      try { sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: chaveParaBytes(ctx.vapid) }); }
      catch (_) { sub = null; }
    }
    if (sub && ctx && ctx.tipo === 'socio' && ctx.supaUrl && ctx.anon) {
      try {
        await fetch(ctx.supaUrl + '/rest/v1/rpc/portal_push', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'apikey': ctx.anon },
          body: JSON.stringify({ p_gym: ctx.gym, p_slug: ctx.slug, p_sub: sub.toJSON() })
        });
      } catch (_) { /* a app volta a registar quando for aberta */ }
    }
    // Se a app estiver aberta, manda religar já (gestor e sócio)
    const l = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    l.forEach(c => c.postMessage({ tipo: 'push-renovado' }));
  })());
});

// Teste pedido pela app: mostra uma notificação depois de alguns segundos (a app pode já estar fechada)
self.addEventListener('message', (e) => {
  if (!e.data || e.data.tipo !== 'teste') return;
  const ms = Math.min(Number(e.data.ms) || 10000, 20000);
  e.waitUntil(new Promise(r => setTimeout(r, ms)).then(() =>
    self.registration.showNotification('Ringue', { body: 'Teste: as notificações funcionam neste telemóvel ✅', icon: 'icon-192.png', badge: 'icon-192.png', tag: 'teste' })));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || './';
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then(todas => {
        // Só janelas da app: o mesmo domínio pode ter outros sites e páginas
        const l = todas.filter(c => eApp(c.url));
        // App já aberta: leva-a para o ecrã da notificação (ex.: conversa), não só para a frente
        if(l.length){
          const w = l[0];
          return w.focus().then(f => (url && url !== './' && f && f.navigate) ? f.navigate(url) : f).catch(() => w.focus());
        }
        return self.clients.openWindow(url);
      })
  );
});
