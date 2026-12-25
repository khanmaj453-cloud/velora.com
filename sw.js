/* ============================================================
   VELORA — Service Worker
   Offline-first app shell + runtime caching for GET requests
   ============================================================ */

const CACHE_VERSION = "velora-v1.0.0";
const APP_SHELL_CACHE = `${CACHE_VERSION}-shell`;
const RUNTIME_CACHE   = `${CACHE_VERSION}-runtime`;

/* App shell files (must exist at these paths) */
const APP_SHELL_URLS = [
  "/",
  "/index.html",
  "/manifest.json",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-192.png",
  "/icons/icon-maskable-512.png"
];

/* ---------- INSTALL ---------- */
self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(APP_SHELL_CACHE);
      /* Add each URL individually so one missing file doesn't fail the whole install */
      await Promise.all(
        APP_SHELL_URLS.map(async (url) => {
          try { await cache.add(new Request(url, { cache: "reload" })); }
          catch (_) { /* ignore missing optional icons */ }
        })
      );
      await self.skipWaiting();
    })()
  );
});

/* ---------- ACTIVATE ---------- */
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter(k => k !== APP_SHELL_CACHE && k !== RUNTIME_CACHE)
          .map(k => caches.delete(k))
      );
      await self.clients.claim();
    })()
  );
});

/* ---------- FETCH ---------- */
self.addEventListener("fetch", (event) => {
  const req = event.request;

  /* Only handle GET */
  if (req.method !== "GET") return;

  const url = new URL(req.url);

  /* Never cache cross-origin API calls (Supabase, Cloudinary, Google, etc.) */
  const isSameOrigin = url.origin === self.location.origin;
  if (!isSameOrigin) {
    event.respondWith(fetch(req).catch(() => new Response("", { status: 503 })));
    return;
  }

  /* Skip Supabase auth callback / oauth fragments from SW caching */
  if (url.pathname.startsWith("/auth/") || url.searchParams.has("code")) {
    event.respondWith(fetch(req));
    return;
  }

  /* Navigation requests → app shell (offline fallback to index.html) */
  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(req);
          const cache = await caches.open(RUNTIME_CACHE);
          cache.put(req, fresh.clone()).catch(()=>{});
          return fresh;
        } catch (_) {
          const shell = await caches.open(APP_SHELL_CACHE);
          return (await shell.match("/index.html")) ||
                 (await shell.match("/")) ||
                 new Response("Offline", { status: 503 });
        }
      })()
    );
    return;
  }

  /* Static assets (images, scripts, styles, icons, manifest) → cache-first with update */
  const dest = req.destination;
  const isStatic = ["image", "style", "script", "font", "manifest"].includes(dest)
                || /\.(png|jpg|jpeg|gif|webp|svg|ico|css|js|woff2?|json)$/i.test(url.pathname);

  if (isStatic) {
    event.respondWith(
      (async () => {
        const cached = await caches.match(req);
        if (cached) {
          /* Refresh in background */
          fetch(req).then(res => {
            if (res && res.ok) {
              caches.open(RUNTIME_CACHE).then(c => c.put(req, res.clone())).catch(()=>{});
            }
          }).catch(()=>{});
          return cached;
        }
        try {
          const fresh = await fetch(req);
          if (fresh && fresh.ok) {
            const cache = await caches.open(RUNTIME_CACHE);
            cache.put(req, fresh.clone()).catch(()=>{});
          }
          return fresh;
        } catch (_) {
          if (dest === "image") {
            return new Response(
              `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="#221d4d"/></svg>`,
              { headers: { "Content-Type": "image/svg+xml" } }
            );
          }
          return new Response("", { status: 503 });
        }
      })()
    );
    return;
  }

  /* Everything else → network-first with cache fallback */
  event.respondWith(
    (async () => {
      try {
        const fresh = await fetch(req);
        if (fresh && fresh.ok) {
          const cache = await caches.open(RUNTIME_CACHE);
          cache.put(req, fresh.clone()).catch(()=>{});
        }
        return fresh;
      } catch (_) {
        const cached = await caches.match(req);
        if (cached) return cached;
        return new Response("", { status: 503 });
      }
    })()
  );
});

/* ---------- MESSAGE ---------- */
self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") {
    self.skipWaiting();
  }
  if (event.data === "CLEAR_CACHES") {
    event.waitUntil(
      caches.keys().then(keys => Promise.all(keys.map(k => caches.delete(k))))
    );
  }
});
