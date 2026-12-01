const release = new URL(self.location.href).searchParams.get('v') || 'dev';
const cacheName = `piano-static-${release}`;
const publicAssets = /^\/(?:assets|js)\//;
const publicFiles = new Set(['/style.css', '/site.webmanifest', '/quick-start.html']);

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('piano-static-') && key !== cacheName) await caches.delete(key);
    await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
    const { request } = event;
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.origin !== self.location.origin || request.headers.has('range')) return;
    if (!publicAssets.test(url.pathname) && !publicFiles.has(url.pathname)) return;
    event.respondWith((async () => {
        const cache = await caches.open(cacheName).catch(() => null);
        if (url.searchParams.get('v') === release) {
            const existing = await cache?.match(request);
            if (existing) return existing;
        }
        try {
            const response = await fetch(request);
            if (cache && response.ok && response.type === 'basic') await cache.put(request, response.clone()).catch(() => {});
            return response;
        } catch (error) {
            const fallback = await cache?.match(request);
            if (fallback) return fallback;
            throw error;
        }
    })());
});
