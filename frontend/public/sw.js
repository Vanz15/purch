/* Purch service worker: offline app shell, static asset cache, web push. */
const VERSION = "purch-v15";
const STATIC_CACHE = `${VERSION}-static`;
const PAGE_CACHE = `${VERSION}-pages`;
const RSC_CACHE = `${VERSION}-rsc`;

const PRECACHE_PAGES = ["/offline", "/home", "/log", "/wallets", "/plan"];
const PRECACHE_ASSETS = [
  "/manifest.webmanifest",
  "/icon-192.png",
  "/icon-512.png",
  "/apple-icon.png",
  "/mascot-base.webp",
];
// A self-contained last-resort offline page (used only if /offline isn't cached).
const OFFLINE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline — Purch</title><style>body{margin:0;font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#f5f5f7;color:#181925;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px}main{max-width:380px;background:#fff;border-radius:24px;padding:28px;box-shadow:0 10px 30px rgba(24,25,37,.08)}h1{font-size:24px;margin:0 0 10px}p{line-height:1.6;color:#55555f;font-size:14px}a{display:inline-block;margin-top:14px;margin-right:8px;padding:11px 18px;border-radius:999px;background:#181925;color:#fff;text-decoration:none;font-weight:600;font-size:14px}</style></head><body><main><h1>You're offline</h1><p>Purch opened without a connection. Manual logging still works once the app loads; AI chat is paused until you're back online.</p><a href="/log">Open Log</a><a href="/home" style="background:#eceaf8;color:#3f339b">Home</a></main></body></html>`;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const pages = await caches.open(PAGE_CACHE);
      const assets = await caches.open(STATIC_CACHE);
      const rsc = await caches.open(RSC_CACHE);

      await Promise.allSettled(
        PRECACHE_ASSETS.map(async (url) => {
          const res = await fetch(url, { cache: "reload" });
          if (res && res.ok) await assets.put(url, res.clone());
        })
      );

      await Promise.allSettled(
        PRECACHE_PAGES.map(async (url) => {
          try {
            const res = await fetch(url, { cache: "reload" });
            if (!res || !res.ok) return;
            const html = await res.clone().text();
            await pages.put(url, res.clone());
            // Cache this page's hashed JS/CSS chunks so it can hydrate offline.
            const chunks = new Set();
            const re = /\/_next\/static\/[^"'\s<>]+?\.(?:js|css)/g;
            let m;
            while ((m = re.exec(html))) chunks.add(m[0]);
            await Promise.allSettled(
              Array.from(chunks).map(async (chunk) => {
                if (await assets.match(chunk)) return;
                const cRes = await fetch(chunk, { cache: "reload" });
                if (cRes && cRes.ok) await assets.put(chunk, cRes.clone());
              })
            );
          } catch {
            /* a page failing to precache must not fail SW install */
          }
        })
      );

      // Best-effort RSC payload prefetch so client-side navigation between
      // cached pages still works offline.
      await Promise.allSettled(
        PRECACHE_PAGES.map(async (url) => {
          try {
            const res = await fetch(url, {
              headers: { RSC: "1", "Next-Router-Prefetch": "1" },
              cache: "reload",
            });
            const type = res.headers.get("content-type") || "";
            if (res.ok && type.includes("text/x-component")) {
              await rsc.put(new Request(new URL(url, self.location.origin).href), res.clone());
            }
          } catch {
            /* ignore */
          }
        })
      );

      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([STATIC_CACHE, PAGE_CACHE, RSC_CACHE]);
      const keys = await caches.keys();
      await Promise.allSettled(keys.filter((k) => k.startsWith("purch-") && !keep.has(k)).map((k) => caches.delete(k)));
      await self.clients.claim();
    })()
  );
});

function canonical(pathname) {
  return new URL(pathname, self.location.origin).href;
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request, { ignoreSearch: true });
  if (hit) return hit;
  const res = await fetch(request);
  if (res && res.ok) await cache.put(request, res.clone());
  return res;
}

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    return await fetch(request);
  } catch {
    const hit = await cache.match(request, { ignoreSearch: true });
    if (hit) return hit;
    return new Response("", { status: 504, statusText: "Offline" });
  }
}

async function networkFirstPage(request) {
  const url = new URL(request.url);
  try {
    const res = await fetch(request);
    if (res && res.ok) {
      const cache = await caches.open(PAGE_CACHE);
      await cache.put(canonical(url.pathname), res.clone());
    }
    return res;
  } catch {
    const cache = await caches.open(PAGE_CACHE);
    const hit =
      (await cache.match(canonical(url.pathname))) ||
      (await caches.match(request, { ignoreSearch: true }));
    if (hit) return hit;
    const offline = await cache.match("/offline");
    if (offline) return offline;
    return new Response(OFFLINE_HTML, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  }
}

async function networkFirstRsc(request) {
  const url = new URL(request.url);
  const key = canonical(url.pathname);
  const rsc = await caches.open(RSC_CACHE);
  try {
    const res = await fetch(request);
    const type = res.headers.get("content-type") || "";
    if (res && res.ok && type.includes("text/x-component")) {
      await rsc.put(key, res.clone());
    }
    return res;
  } catch {
    const hit = await rsc.match(key);
    if (hit) return hit;
    return new Response("", { status: 504, statusText: "Offline" });
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Never cache API responses (financial data + auth). Offline Log has its own
  // per-user localStorage snapshot + sync queue.
  if (url.pathname.startsWith("/api/")) return;

  if (req.mode === "navigate") {
    event.respondWith(networkFirstPage(req));
    return;
  }
  const isRsc =
    url.searchParams.has("_rsc") ||
    req.headers.get("RSC") === "1" ||
    req.headers.get("Next-Router-Prefetch") === "1";
  if (isRsc) {
    event.respondWith(networkFirstRsc(req));
    return;
  }
  if (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/_next/image") ||
    /\.(?:png|jpe?g|webp|svg|ico|css|js|woff2?)$/i.test(url.pathname)
  ) {
    event.respondWith(cacheFirst(req, STATIC_CACHE));
    return;
  }
  event.respondWith(networkFirst(req, STATIC_CACHE));
});

/* ── Web push ─────────────────────────────────────────────────────────── */
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "Purch", body: event.data ? event.data.text() : "" };
  }
  const title = data.title || "Purch";
  const tag = data.tag || "purch";
  const options = {
    body: data.body || "",
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    tag,
    renotify: true,
    data: { url: data.url || "/home", tag },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

function isAddEntryTarget(rawUrl) {
  try {
    const u = new URL(rawUrl, self.location.origin);
    return u.origin === self.location.origin && u.pathname === "/log" && u.searchParams.get("add") === "1";
  } catch {
    return false;
  }
}

// Ask an open tab/PWA window to run the in-app "+" action (mirrors the mobile
// dock button: open the Add sheet on Log, or client-side navigate to /log?add=1).
// Resolves true only when the page acknowledges, so stale pages fall back to a
// full navigation instead of silently dropping the tap.
function askClientToOpenAdd(client) {
  if (!("postMessage" in client)) return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), 900);
    try {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => done(true);
      client.postMessage({ type: "PURCH_OPEN_ADD" }, [channel.port2]);
    } catch {
      done(false);
    }
  });
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const rawUrl = data.url || "/home";
  const tag = data.tag || "";
  // Log reminders open the Add sheet directly. Older reminders sent before
  // url became /log?add=1 are still recognized by their tag.
  const openAdd = String(tag).startsWith("log-reminder") || isAddEntryTarget(rawUrl) || rawUrl === "/log";
  const target = new URL(openAdd ? "/log?add=1" : rawUrl, self.location.origin).href;
  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const clients = all
        .filter((c) => c.url.startsWith(self.location.origin))
        .sort((a, b) => Number(Boolean(b.focused)) - Number(Boolean(a.focused)));
      if (clients.length > 0) {
        const client = clients[0];
        try {
          await client.focus();
        } catch {
          /* focus is best effort; still try to message/navigate */
        }
        if (openAdd && (await askClientToOpenAdd(client))) return;
        try {
          if ("navigate" in client) {
            await client.navigate(target);
            return;
          }
        } catch {
          /* fall through to openWindow */
        }
      }
      if (self.clients.openWindow) await self.clients.openWindow(target);
    })()
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});
