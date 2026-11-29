// Service worker: deixa o app instalável e abrindo rápido (e sem internet).
// Fotos NÃO passam por aqui; só os arquivos do próprio app. A IA (CDN jsdelivr e Hugging Face)
// é de outro domínio, então passa direto e fica no cache próprio da biblioteca.
const VERSION = 'seleta-v2';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/main.js', 'js/ui.js', 'js/config.js', 'js/auth.js', 'js/photos.js', 'js/drive.js', 'js/store.js',
  'js/thumbs.js', 'js/demo.js', 'js/similar.js', 'js/zoom.js', 'js/viewer.js', 'js/importer.js',
  'js/swipe.js', 'js/review.js', 'js/compare.js', 'js/exporter.js', 'js/embed.js', 'js/embed-worker.js',
  'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('seleta-v') && k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/api/')) return;
  // rede primeiro (para receber atualizações), cache se estiver sem internet
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html')))
  );
});
