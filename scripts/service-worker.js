// Keep the previous worker active until its last window closes. Never cache
// API responses or user recordings. The public soundcheck is a shell asset.
const scope = self.registration.scope
const loopback =
  new URL(self.location.href).searchParams.get('host') === 'loopback' &&
  self.location.hostname === '127.0.0.1'
const prefix = 'voxworks-' + scope + '-'
const current = prefix + '__HASH__'
const shell = new Set(__SHELL__.map((path) => new URL(path, scope).href))
self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(current)
      .then((cache) => cache.addAll([...shell].map((url) => new Request(url, { cache: 'reload' })))),
  )
})
self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith(prefix) && name !== current) await caches.delete(name)
      await self.clients.claim()
    })(),
  )
})
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(scope)) return
  const url = new URL(e.request.url)
  url.search = ''
  if (url.href === scope) url.pathname += 'index.html'
  if (!shell.has(url.href)) return
  const cached = async () => (await (await caches.open(current)).match(url.href)) || Response.error()
  // The host is required for the local home. Read its current UI and WASM together
  // on the first launch after an npm upgrade. Static Pages stays entirely cache-first.
  e.respondWith(loopback ? fetch(e.request).catch(cached) : cached())
})
