// Service Worker ligero para habilitar instalación PWA standalone en Android / Samsung
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  // No interceptar streams de video/audio ni peticiones de API para mantener Range 206 intacto
  const url = new URL(event.request.url);
  if (url.pathname.startsWith('/api/')) return;
  event.respondWith(fetch(event.request));
});
