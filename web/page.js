// Runs before index.html: sends its requests to the worker, and keeps the app on the phone so it also opens without internet.
const worker = new Worker('worker.js', { type: 'module' })
const real = window.fetch
window.fetch = async (url, { method = 'GET', headers, body } = {}) => {
  if (!String(url).startsWith('/api/')) return real(url, { method, headers, body })
  const { port1, port2 } = new MessageChannel()
  const answer = await new Promise(done => { port1.onmessage = e => done(e.data); worker.postMessage({ method, url, headers, body }, [port2]) })
  return new Response(answer.body, answer)
}
navigator.storage?.persist?.()
// Only one page at a time can use the recipes, so a page that is left lets go of them, and starts again when someone comes back to it.
let left = false
const back = () => { if (left && !document.hidden) location.reload() }
addEventListener('pagehide', () => { left = true; worker.terminate() })
addEventListener('pageshow', back)
document.addEventListener('visibilitychange', back)

// The browser loads photos past fetch, so a photo of the cookbook is fetched here first.
const photos = new Map(), src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src'), waiting = new WeakMap()
Object.defineProperty(HTMLImageElement.prototype, 'src', { ...src,
  get() { return waiting.get(this) ?? src.get.call(this) },
  set(url) {
    waiting.delete(this)
    if (!String(url).startsWith('/api/')) return src.set.call(this, url)
    waiting.set(this, url)
    if (!photos.has(url)) photos.set(url, fetch(url).then(async res => res.ok ? URL.createObjectURL(await res.blob()) : 'data:,'))
    photos.get(url).then(found => { if (waiting.get(this) === url) { waiting.delete(this); src.set.call(this, found) } })
  } })

// Without this the app still works, but only with internet.
navigator.serviceWorker?.register('sw.js').then(app => document.addEventListener('visibilitychange', () => { if (!document.hidden) app.update().catch(() => {}) })).catch(e => console.error(e))

// An iPhone saves a file through its share sheet.
document.addEventListener('click', async e => {
  if (!e.target.closest?.('a[href="/api/backup"]')) return
  e.preventDefault()
  const file = new File([await (await fetch('/api/backup')).blob()], `cookbook-backup-${new Date().toISOString().slice(0, 10)}.json`, { type: 'application/json' })
  if (navigator.standalone && navigator.canShare?.({ files: [file] })) return navigator.share({ files: [file] }).catch(() => {})
  const href = URL.createObjectURL(file)
  Object.assign(document.createElement('a'), { href, download: file.name }).click()
  setTimeout(() => URL.revokeObjectURL(href), 60_000)
})
