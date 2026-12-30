// The cookbook itself, inside the browser of an iPhone. page.js sends the requests of index.html here.
import { openStorage } from './node.js'

const ready = (async () => {
  await openStorage()
  const { createApp } = await import('../server.js')
  return createApp({ dbPath: '/data/recipes.db', phone: true, store: WEB_STORE, people: WEB_PEOPLE })
})()
ready.catch(() => {})

self.onmessage = async ({ data: { method, url, headers, body }, ports: [port] }) => {
  const answer = (status, type, body = '') => port.postMessage({ status, headers: { 'content-type': type }, body })
  try {
    const { handler } = await ready, listeners = {}
    const req = { method, url, headers: { ...headers, host: 'localhost' }, destroy() {}, on(event, f) {
      if (event === 'data' && body) f(new TextEncoder().encode(body))
      if (event === 'end') f()
    } }
    let status, type
    const res = { headersSent: false, setHeader() {}, on(event, f) { listeners[event] = f },
      writeHead(code, headers) { status = code; type = headers['content-type']; this.headersSent = true; return this },
      end(body) { answer(status, type, body); listeners.finish?.() } }
    handler(req, res)
  } catch (e) {
    console.error(e)
    // The browser gives the files to one page at a time.
    answer(503, 'application/json', JSON.stringify({ error: e.name === 'NoModificationAllowedError' || /access handle/i.test(e.message) ? 'The cookbook is already open in another tab. Close that one and open this page again.' : 'This phone cannot open the cookbook. Update to the newest iOS and turn off private browsing.' }))
  }
}
