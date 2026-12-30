// Personal codes. A code unlocks one locked box in phone/people.json, which is public: the name, the key to the recipe storage and the AI key.
// Codes have fifteen digits and are slow to try, so a box cannot be opened by guessing. Do not make them shorter: the boxes are public.
// On the Mac: npm run person -- Name    makes a code, or shows it again
//             npm run person            locks the present keys and names in every box again, after changing a key
import { execFileSync } from 'node:child_process'
import { createCipheriv, randomBytes, randomInt, scrypt } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

export const PEOPLE = 'https://raw.githubusercontent.com/MeesterMaxie/my-cookbook/main/phone/people.json'
const clean = code => String(code).toUpperCase().replace(/[^A-Z0-9]/g, '')
const stretch = (code, salt) => promisify(scrypt)(clean(code), Buffer.from(salt, 'base64'), 32, { N: 2 ** 16, r: 8, p: 1, maxmem: 2 ** 27 })

export const newCode = () => Array.from({ length: 5 }, () => String(randomInt(1000)).padStart(3, '0')).join(' ')

export async function lock(person, code, salt) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', await stretch(code, salt), iv)
  return Buffer.concat([iv, cipher.update(JSON.stringify(person)), cipher.final(), cipher.getAuthTag()]).toString('base64')
}

// The person this code belongs to, or null.
export async function unlock({ salt, boxes }, code) {
  if (![10, 15].includes(clean(code).length)) return null // ten: the first codes, with letters
  const key = await crypto.subtle.importKey('raw', await stretch(code, salt), 'AES-GCM', false, ['decrypt']) // this way also works in a browser
  for (const box of boxes) {
    const data = Buffer.from(box, 'base64')
    try { return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.subarray(0, 12) }, key, data.subarray(12)))) } catch {}
  }
  return null
}

async function manage(name) {
  const here = import.meta.dirname, listFile = join(here, 'data/people.json'), app = join(homedir(), 'Library/Application Support/My Cookbook/data')
  const stop = words => { console.error(words); process.exit(1) }
  const read = file => existsSync(file) ? readFileSync(file, 'utf8').trim() : ''
  if (existsSync(join(here, '.env'))) process.loadEnvFile(join(here, '.env'))
  const key = read(join(app, 'share-key')), ai = read(join(app, 'ai-key')) || process.env.ANTHROPIC_API_KEY || ''
  if (!key) stop('First fill in the sharing key in the Mac app, under Settings.')
  if (!ai) stop('No AI key found in .env or in the Mac app.')
  const { STORE } = await import('./sync.js')
  const res = await fetch(STORE, { headers: { authorization: `Bearer ${key}`, 'user-agent': 'my-cookbook' } })
  if (!res.ok) stop(`The sharing key in the Mac app does not open the recipe storage (${res.status}). Fill in a new one there first.`)

  const list = existsSync(listFile) ? JSON.parse(readFileSync(listFile, 'utf8')) : { salt: randomBytes(16).toString('base64'), people: [] }
  let person = list.people.find(p => p.name.toLowerCase() === name.toLowerCase())
  // The first one gets the recipes that are already in the storage.
  if (name && !person) list.people.push(person = { id: list.people.length ? randomBytes(6).toString('hex') : 'recipes', name, code: newCode() })
  if (!list.people.length) stop('Say who it is for: npm run person -- Name')
  mkdirSync(join(here, 'data'), { recursive: true })
  writeFileSync(listFile, JSON.stringify(list, null, 1), { mode: 0o600 })
  writeFileSync(join(here, 'data/Codes.txt'), 'My Cookbook passwords. Only give one to the person it is for. Any username works.\n\n' + list.people.map(p => `${p.name.padEnd(12)} ${p.code}\n`).join(''), { mode: 0o600 })
  const names = Object.fromEntries(list.people.map(p => [p.id, p.name])) // for the Community page
  const boxes = await Promise.all(list.people.flatMap(({ id, name, code, old }) => [code, old].filter(Boolean).map(c => lock({ id, name, key, ai, owner: list.people[0].name, names }, c, list.salt)))) // old: a code still in use on a device
  writeFileSync(join(here, 'phone/people.json'), JSON.stringify({ salt: list.salt, boxes }, null, 1))
  const git = (...args) => execFileSync('git', args, { cwd: here, stdio: ['ignore', 'ignore', 'inherit'] })
  git('add', 'phone/people.json')
  git('commit', '-m', 'Update the personal codes', '--', 'phone/people.json')
  git('push')
  for (const p of person ? [person] : list.people) console.log(`${p.name}: ${p.code}`)
  console.log('It works in about five minutes. Only give a code to the person it is for.')
}

if (import.meta.main) await manage(process.argv.slice(2).join(' ').trim().slice(0, 40))
