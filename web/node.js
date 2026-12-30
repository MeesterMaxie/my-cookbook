// Stands in for Node inside a browser worker, so the iPhone runs the same server.js as every other device. Only has what the cookbook uses there.
import sha256 from 'fast-sha256'
import init from '@sqlite.org/sqlite-wasm'

export const process = globalThis.process = { env: { WEB: '1' }, argv: [], version: '', platform: 'browser' }

const fromBase64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/]/g, '')), c => c.charCodeAt(0))
export class Buffer extends Uint8Array {
  static from(value, encoding) {
    if (typeof value !== 'string') return new Buffer(value)
    return new Buffer(encoding === 'base64' || encoding === 'base64url' ? fromBase64(value) : encoding === 'hex' ? value.match(/../g)?.map(h => parseInt(h, 16)) ?? [] : new TextEncoder().encode(value))
  }
  static concat(parts) {
    const all = new Buffer(parts.reduce((n, p) => n + p.length, 0))
    let at = 0
    for (const p of parts) { all.set(p, at); at += p.length }
    return all
  }
  toString(encoding) {
    if (encoding === 'hex') return Array.from(this, b => b.toString(16).padStart(2, '0')).join('')
    if (!encoding?.startsWith('base64')) return new TextDecoder().decode(this)
    let text = ''
    for (let i = 0; i < this.length; i += 0x8000) text += String.fromCharCode(...new Uint8Array(this.buffer, this.byteOffset + i, Math.min(0x8000, this.length - i)))
    const base64 = btoa(text)
    return encoding === 'base64url' ? base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : base64
  }
}
const bytes = v => typeof v === 'string' ? new TextEncoder().encode(v) : v

// node:crypto
export const randomBytes = n => new Buffer(crypto.getRandomValues(new Uint8Array(n)))
export const randomInt = n => crypto.getRandomValues(new Uint32Array(1))[0] % n
export const randomUUID = () => crypto.randomUUID()
export const timingSafeEqual = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])
export const createHash = () => {
  const hash = new sha256.Hash()
  return { update(v) { hash.update(bytes(v)); return this }, digest: encoding => { const d = new Buffer(hash.digest()); return encoding ? d.toString(encoding) : d } }
}
// scrypt, as in RFC 7914.
export function scryptSync(password, salt, length, { N = 16384, r = 8, p = 1 } = {}) {
  const B = sha256.pbkdf2(bytes(password), bytes(salt), 1, p * 128 * r), size = 32 * r, x = new Uint32Array(16), V = new Uint32Array(N * size)
  const words = new DataView(B.buffer, B.byteOffset, B.length)
  let X = new Uint32Array(size), Y = new Uint32Array(size)
  const mix = () => {
    x.set(X.subarray(size - 16))
    for (let i = 0; i < size; i += 16) {
      for (let j = 0; j < 16; j++) x[j] ^= X[i + j]
      let [a, b, c, d, e, f, g, h, k, l, m, n, o, q, s, t] = x, u
      for (let round = 0; round < 4; round++) {
        u = a + o | 0; e ^= u << 7 | u >>> 25; u = e + a | 0; k ^= u << 9 | u >>> 23; u = k + e | 0; o ^= u << 13 | u >>> 19; u = o + k | 0; a ^= u << 18 | u >>> 14
        u = f + b | 0; l ^= u << 7 | u >>> 25; u = l + f | 0; q ^= u << 9 | u >>> 23; u = q + l | 0; b ^= u << 13 | u >>> 19; u = b + q | 0; f ^= u << 18 | u >>> 14
        u = m + g | 0; s ^= u << 7 | u >>> 25; u = s + m | 0; c ^= u << 9 | u >>> 23; u = c + s | 0; g ^= u << 13 | u >>> 19; u = g + c | 0; m ^= u << 18 | u >>> 14
        u = t + n | 0; d ^= u << 7 | u >>> 25; u = d + t | 0; h ^= u << 9 | u >>> 23; u = h + d | 0; n ^= u << 13 | u >>> 19; u = n + h | 0; t ^= u << 18 | u >>> 14
        u = a + d | 0; b ^= u << 7 | u >>> 25; u = b + a | 0; c ^= u << 9 | u >>> 23; u = c + b | 0; d ^= u << 13 | u >>> 19; u = d + c | 0; a ^= u << 18 | u >>> 14
        u = f + e | 0; g ^= u << 7 | u >>> 25; u = g + f | 0; h ^= u << 9 | u >>> 23; u = h + g | 0; e ^= u << 13 | u >>> 19; u = e + h | 0; f ^= u << 18 | u >>> 14
        u = m + l | 0; n ^= u << 7 | u >>> 25; u = n + m | 0; k ^= u << 9 | u >>> 23; u = k + n | 0; l ^= u << 13 | u >>> 19; u = l + k | 0; m ^= u << 18 | u >>> 14
        u = t + s | 0; o ^= u << 7 | u >>> 25; u = o + t | 0; q ^= u << 9 | u >>> 23; u = q + o | 0; s ^= u << 13 | u >>> 19; u = s + q | 0; t ^= u << 18 | u >>> 14
      }
      ;[a, b, c, d, e, f, g, h, k, l, m, n, o, q, s, t].forEach((v, j) => { x[j] += v })
      Y.set(x, (i / 16 % 2 ? size / 2 : 0) + (i >> 5) * 16)
    }
    [X, Y] = [Y, X]
  }
  for (let part = 0; part < p; part++) {
    for (let i = 0; i < size; i++) X[i] = words.getUint32((part * size + i) * 4, true)
    for (let i = 0; i < N; i++) { V.set(X, i * size); mix() }
    for (let i = 0; i < N; i++) {
      const at = (X[size - 16] & N - 1) * size
      for (let j = 0; j < size; j++) X[j] ^= V[at + j]
      mix()
    }
    for (let i = 0; i < size; i++) words.setUint32((part * size + i) * 4, X[i], true)
  }
  return new Buffer(sha256.pbkdf2(bytes(password), B, 1, length))
}
export const scrypt = (password, salt, length, options, done) => { done ??= options; try { done(null, scryptSync(password, salt, length, typeof options === 'object' ? options : {})) } catch (e) { done(e) } }

// node:sqlite, on the private files a web app gets.
let pool, files
export async function openStorage() {
  const sqlite = await init()
  // A page that was just closed or reloaded can hold on to the files for a moment.
  for (let tries = 1; !pool; tries++) try { pool = await sqlite.installOpfsSAHPoolVfs({ initialCapacity: 24, forceReinitIfPreviouslyFailed: true }) } catch (e) {
    if (tries === 20) throw e
    await new Promise(done => setTimeout(done, 250))
  }
  files = new DatabaseSync('/files')
  files.exec('CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, data TEXT NOT NULL)')
}
class Statement {
  constructor(db, sql) { this.db = db; this.statement = db.prepare(sql) }
  start(values) {
    this.statement.reset(true)
    const [first] = values
    if (values.length === 1 && first && typeof first === 'object' && !(first instanceof Uint8Array)) this.statement.bind(Object.fromEntries(Object.entries(first).map(([k, v]) => [':' + k, v])))
    else if (values.length) this.statement.bind(values)
    return this.statement
  }
  all(...values) { const s = this.start(values), rows = []; try { while (s.step()) rows.push(s.get({})) } finally { s.reset() } return rows }
  get(...values) { const s = this.start(values); try { return s.step() ? s.get({}) : undefined } finally { s.reset() } }
  run(...values) {
    const s = this.start(values)
    try { while (s.step()); } finally { s.reset() }
    return { changes: this.db.changes(), lastInsertRowid: Number(this.db.selectValue('SELECT last_insert_rowid()')) }
  }
}
export class DatabaseSync {
  constructor(path) { this.db = new pool.OpfsSAHPoolDb(path) }
  exec(sql) { this.db.exec(sql) }
  prepare(sql) { return new Statement(this.db, sql) }
  close() { this.db.close() }
}

// node:fs. Databases are files of their own, the few small texts go together in one database, so writing one is all or nothing.
const isDb = path => /\.db(\.new)?$/.test(path)
export const existsSync = path => isDb(path) ? pool.getFileNames().includes(path) : !!files.prepare('SELECT 1 FROM files WHERE path = ?').get(path)
export const readFileSync = path => files.prepare('SELECT data FROM files WHERE path = ?').get(path).data
export const writeFileSync = (path, data) => { files.prepare('INSERT OR REPLACE INTO files VALUES (?, ?)').run(path, data) }
export const rmSync = path => { isDb(path) ? pool.unlink(path) : files.prepare('DELETE FROM files WHERE path = ?').run(path) }
// The new name only counts once the whole copy is there, and the old one is removed last.
export function renameSync(from, to) { const data = pool.exportFile(from); pool.unlink(to); pool.importDb(to, data); pool.unlink(from) }

// node:http: worker.js calls the handler itself.
export const createServer = handler => ({ handler })

// The rest.
export const promisify = f => (...args) => new Promise((done, fail) => f(...args, (e, value) => e ? fail(e) : done(value)))
export const join = (...parts) => parts.join('/').replace(/\/+/g, '/')
export const dirname = path => path.replace(/\/[^/]*$/, '') || '/'
export const tmpdir = () => '/', homedir = tmpdir
export const isIP = host => /^[\d.]+$|:/.test(host) ? 4 : 0
export class BlockList { addSubnet() {} }
export const pathToFileURL = String
const timer = globalThis.setInterval
export const setInterval = (...args) => { timer(...args); return { unref() {} } }
// Only for links, videos and the Mac itself, which importer.js and people.js do not get to here.
const not = () => { throw new Error('Not in a browser') }
export { not as mkdirSync, not as networkInterfaces, not as execFile, not as execFileSync, not as lookup, not as mkdtemp, not as readdir, not as readFile, not as rm, not as writeFile, not as createInterface, not as createCipheriv }
export default {}
