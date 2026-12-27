// Starts the cookbook inside the Android or Mac app, and fetches a newer version from GitHub for the next start.
import { spawn } from 'node:child_process'
import { createPublicKey, verify } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const FROM = 'https://raw.githubusercontent.com/MeesterMaxie/my-cookbook/main/phone/update.json'
const read = file => existsSync(file) ? readFileSync(file, 'utf8').trim() : ''
const start = async dir => (await import(pathToFileURL(join(dir, 'server.js')))).start()

// The files of an update, or null if there is nothing newer. Only updates signed on the Mac are used.
export function openUpdate(text, key, current) {
  const { content, signature } = JSON.parse(text)
  if (!verify(null, Buffer.from(content), createPublicKey(key), Buffer.from(signature, 'base64'))) throw new Error('This update is not signed by the owner')
  const { version, files } = JSON.parse(content)
  if (!/^\d{14}$/.test(version) || !Object.keys(files).every(name => /^\w[\w.-]*$/.test(name))) throw new Error('This update is not valid')
  return version > current ? { version, files } : null
}

// Starts a version next to the running one, with an empty cookbook, to see that it works on this phone.
async function tryOut(home, dir) {
  const data = mkdtempSync(join(tmpdir(), 'try-')), port = 20000 + Math.floor(Math.random() * 40000)
  const child = spawn(process.execPath, [join(home, 'phone.js'), 'try', dir], { env: { ...process.env, PHONE: '1', DATA_DIR: data, PORT: String(port), PASSCODE: 'try' }, stdio: ['pipe', 'pipe', 'inherit'] })
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000)
  try {
    await new Promise((done, fail) => { child.on('error', fail); child.on('exit', () => fail(new Error('The new version does not start'))); child.stdout.on('data', d => String(d).includes('@ready') && done()) })
    for (const path of ['', 'api/me', 'api/recipes']) {
      const res = await fetch(`http://127.0.0.1:${port}/${path}`, { headers: { authorization: 'Basic ' + btoa('cookbook:try') }, signal: AbortSignal.timeout(10_000) })
      if (!res.ok) throw new Error(`The new version answers ${res.status} on /${path}`)
    }
  } finally { clearTimeout(timer); child.kill('SIGKILL'); rmSync(data, { recursive: true, force: true }) }
}

export async function update(home, url = FROM) {
  const updates = join(home, 'updates'), pointer = join(updates, 'current')
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) })
  if (!res.ok) throw new Error(`GitHub answers ${res.status}`)
  const found = openUpdate(await res.text(), read(join(home, 'update.pub')), read(pointer) || read(join(home, 'version.txt')))
  if (!found) return ''
  const dir = join(updates, found.version)
  mkdirSync(dir, { recursive: true })
  for (const [name, data] of Object.entries(found.files)) writeFileSync(join(dir, name), Buffer.from(data, 'base64'))
  await tryOut(home, dir)
  writeFileSync(pointer + '.new', found.version)
  renameSync(pointer + '.new', pointer) // in one go, so there is always a whole version to start
  return found.version
}

if (import.meta.main) {
  if (process.env.MAC === '1') process.stdin.on('close', () => process.exit()).resume() // the Mac app is gone
  const home = import.meta.dirname, pointer = join(home, 'updates/current')
  if (process.argv[2] === 'try') await start(process.argv[3])
  else {
    const version = read(pointer)
    process.env.VERSION = version || read(join(home, 'version.txt'))
    try { await start(version ? join(home, 'updates', version) : home) } catch (e) {
      if (!version) throw e
      console.error('The update does not start, so the version from the app is used:', e)
      rmSync(pointer)
      process.env.VERSION = read(join(home, 'version.txt'))
      await start(home)
    }
    const check = () => update(home).then(v => v && console.log('Ready for the next start:', v), e => console.log('No update:', e.message))
    check()
    setInterval(check, 60 * 60 * 1000)
  }
}
