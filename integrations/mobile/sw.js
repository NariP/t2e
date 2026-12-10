self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.mode !== "navigate" ||
    event.request.method !== "GET" ||
    url.origin !== self.location.origin ||
    url.pathname !== "/"
  )
    return;
  event.respondWith(
    fetch(event.request).catch(
      () =>
        new Response("Open T2E on your Mac and reconnect to the private network.", {
          status: 503,
          headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
        }),
    ),
  );
});
