/**
 * Service Worker — Offline/PWA support for Global Political Dashboard.
 * Caches the app shell and last-known API responses.
 * Government offices may have restricted or intermittent connectivity.
 */

const CACHE_NAME = 'gpd-v9-20261129-offline-provenance';
const STATIC_ASSETS = [
    '/',
    '/index.html',
    '/pmua-logo.webp',
    '/depa-logo.png',
    '/smart-city-thailand-logo.svg',
    '/axiom-logo.png'
];

// Cache static assets on install
self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(cache => cache.addAll(STATIC_ASSETS))
            .then(() => self.skipWaiting())
    );
});

// Clean old caches on activate
self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then(keys =>
            Promise.all(keys.filter(k => k.startsWith('gpd-') && k !== CACHE_NAME).map(k => caches.delete(k)))
        ).then(() => self.clients.claim())
    );
});

const cacheResponse = async (request, response) => {
    if (!response || !response.ok) return response;
    try {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, response.clone());
    } catch {
        // A storage failure must not hide a successful network response.
    }
    return response;
};

const offlineUnavailable = () => new Response(JSON.stringify({ error: 'Offline; no reading available' }), {
    status: 503,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Tech-Status': 'unavailable' }
});

const offlineReading = async (request) => {
    const cached = await caches.match(request).catch(() => undefined);
    if (!cached) return offlineUnavailable();
    const headers = new Headers(cached.headers);
    const status = headers.get('X-Tech-Status');
    // Preserve explicit non-observation tiers; never replay as live.
    if (!status) headers.set('X-Tech-Status', 'unknown');
    else if (/^(live|cached|stale)$/i.test(status)) headers.set('X-Tech-Status', 'stale');
    headers.set('X-Tech-Cache', 'offline');
    headers.set('Cache-Control', 'no-store');
    return new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers });
};

// Network-first for API and navigations; cache fallback only when offline.
self.addEventListener('fetch', (event) => {
    const { request } = event;
    const url = new URL(request.url);

    // Skip non-GET and all cross-origin requests. API routes are same-origin
    // on globalmonitor.pages.dev via Pages Functions; only third-party fetches
    // should bypass this service worker.
    if (request.method !== 'GET') return;
    if (url.origin !== self.location.origin) return;

    // A health check is evidence of current reachability, never an offline reading.
    if (url.pathname === '/api/health' || url.pathname === '/api/health/') {
        event.respondWith(fetch(request, { cache: 'no-store' }).catch(offlineUnavailable));
        return;
    }

    // API requests: network-first with explicitly qualified offline cache fallback.
    if (url.pathname.startsWith('/api/')) {
        event.respondWith(
            fetch(request)
                .then(response => cacheResponse(request, response))
                .catch(() => offlineReading(request))
        );
        return;
    }

    // Handle navigations after API routes: opening /api/health in a tab is
    // still a health probe, not a request for an offline HTML shell.
    if (request.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html') {
        event.respondWith(
            fetch(request)
                .then(response => cacheResponse(request, response))
                .catch(() => caches.match(request).then(cached => cached || caches.match('/index.html')))
        );
        return;
    }

    // Static assets: cache-first with network fallback
    event.respondWith(
        caches.match(request)
            .then(cached => cached || fetch(request).then(response => cacheResponse(request, response)))
    );
});
