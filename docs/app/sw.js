// Keeps the app itself on the phone. build.mjs fills in the version, so a new one is fetched as a whole and used the next time the app opens.
const CACHE = 'cookbook-' + "b6c1c131280d", FILES = ['./', 'page.js', 'worker.js', 'sqlite3.wasm', 'title.ttf', 'icon.png', 'manifest.json']
self.addEventListener('install', e => e.waitUntil((async () => {
  const cache = await caches.open(CACHE)
  await Promise.all(FILES.map(async f => {
    const res = await fetch(`${f}?v=${"b6c1c131280d"}`, { cache: 'reload' })
    if (!res.ok) throw new Error(`${f}: ${res.status}`)
    await cache.put(f, res)
  }))
  await self.skipWaiting()
})()))
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith('cookbook-') && name !== CACHE) await caches.delete(name)
  await self.clients.claim()
})()))
self.addEventListener('fetch', e => {
  if (e.request.method === 'GET' && e.request.url.startsWith(self.registration.scope)) e.respondWith(caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true })).then(found => found ?? fetch(e.request)))
})
