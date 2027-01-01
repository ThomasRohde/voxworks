// Keep the previous worker active until its last window closes. Never cache
// API responses or user recordings. The public soundcheck is a shell asset.
const scope = self.registration.scope
const loopback =
  new URL(self.location.href).searchParams.get('host') === 'loopback' &&
  self.location.hostname === '127.0.0.1'
const prefix = 'voxworks-' + scope + '-'
const current = prefix + '__HASH__'
const shell = new Set(__SHELL__.map((path) => new URL(path, scope).href))
// Cache each static runtime asset by content. New tabs can finish installing
// an upgrade without overwriting bytes still in use by an older window.
// The loopback edition uses the exact files installed by npm instead.
const engineCache = prefix + 'engine'
const engines = new Map(
  (loopback ? [] : Object.entries(__ENGINE__)).map(([path, hash]) => {
    const url = new URL(path, scope).href
    return [url, { key: url + '?sha256=' + hash, hash }]
  }),
)

async function matches(response, hash) {
  if (!response?.ok || response.redirected) return false
  const digest = await crypto.subtle.digest('SHA-256', await response.arrayBuffer())
  return Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, '0')).join('') === hash
}
async function install() {
  const ui = await caches.open(current)
  await ui.addAll(
    [...shell].map((url) => new Request(url, { cache: 'reload', mode: 'same-origin', redirect: 'error' })),
  )
  if (loopback) return
  const cache = await caches.open(engineCache)
  for (const [url, asset] of engines) {
    if (await matches(await cache.match(asset.key), asset.hash)) continue
    const response = await fetch(url, { cache: 'reload', mode: 'same-origin', redirect: 'error' })
    if (!(await matches(response.clone(), asset.hash))) throw Error('Runtime integrity check failed')
    await cache.put(asset.key, response)
  }
}
self.addEventListener('install', (e) => {
  // A long call saves many snapshots. Keep those POST bodies out of the
  // service worker entirely on supporting browsers. The destination remains
  // our authenticated loopback API. Older browsers use the fetch guard below.
  if (loopback && typeof e.addRoutes === 'function') {
    e.waitUntil(
      e
        .addRoutes({
          condition: { urlPattern: scope + 'api/state', requestMethod: 'POST' },
          source: 'network',
        })
        .catch(() => {}),
    )
  }
  e.waitUntil(install())
})
self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith(prefix) && name !== current && name !== engineCache) await caches.delete(name)
      if (!loopback) {
        const cache = await caches.open(engineCache)
        const keep = new Set([...engines.values()].map((asset) => asset.key))
        for (const request of await cache.keys()) if (!keep.has(request.url)) await cache.delete(request)
      }
      await self.clients.claim()
    })(),
  )
})
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(scope)) return
  const url = new URL(e.request.url)
  url.search = ''
  // Fragment routes (the playback-only practice tab) share the index shell.
  url.hash = ''
  if (url.href === scope) url.pathname += 'index.html'
  const asset = engines.get(url.href)
  if (asset) {
    e.respondWith(
      caches.open(engineCache).then(async (cache) => (await cache.match(asset.key)) || Response.error()),
    )
    return
  }
  if (!shell.has(url.href)) return
  const cached = async () => (await (await caches.open(current)).match(url.href)) || Response.error()
  // The host is required for the local home. Read its current UI and WASM together
  // on the first launch after an npm upgrade. Static Pages stays entirely cache-first.
  e.respondWith(loopback ? fetch(e.request).catch(cached) : cached())
})
