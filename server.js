import Anthropic from '@anthropic-ai/sdk'
import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import * as importer from './importer.js'
import { PEOPLE, unlock } from './people.js'
import { createSync, SAME } from './sync.js'

const { UserError } = importer
const SHARE_PAGE = 'https://meestermaxie.github.io/my-cookbook/'
const MAX_BODY = 25 * 1024 * 1024
const MAX_BACKUP = 300 * 1024 * 1024
const isText = (v, max) => typeof v === 'string' && v.length <= max
const isLines = v => Array.isArray(v) && v.length <= 200 && v.every(x => isText(x, 5000))

export function checkRecipe(r) {
  // Snack and Lunch are no longer choices, but older recipes and backups can still have them. Lunch is now part of Breakfast.
  if (!isText(r?.title, 300) || !r.title.trim()) throw new UserError('Give the recipe a title.')
  if (![r.servings, r.time].every(v => isText(v, 200)) || !isText(r.notes, 20_000) || !isLines(r.ingredients) || !isLines(r.steps)
    || !['', 'Snack', 'Lunch', ...importer.CATEGORIES].includes(r.category ?? '') || !['', ...importer.DISHES].includes(r.dish ?? '')
    || !isText(r.sourceUrl, 2000) || (r.sourceUrl && !/^https?:\/\//.test(r.sourceUrl)))
    throw new UserError('Something in this recipe is not valid.')
  const { title, category = '', dish = '', servings, time, ingredients, steps, notes, sourceUrl } = r
  return { title: title.trim(), category: category === 'Lunch' ? 'Breakfast' : category, dish, servings, time, ingredients, steps, notes, sourceUrl }
}

function readBody(req, limit = MAX_BODY) {
  // Requiring JSON stops other websites from posting here through the browser.
  if (!req.headers['content-type']?.startsWith('application/json')) throw new UserError('Expected JSON.')
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', c => {
      size += c.length
      if (size > limit) { reject(new UserError('That is too large.')); req.destroy() } else chunks.push(c)
    })
    req.on('error', reject)
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks))) } catch { reject(new UserError('Invalid JSON.')) } })
  })
}

async function importRecipe(body, imp, refuseKnown) {
  if (isText(body?.url, 2000) && body.url) {
    const version = isText(body.version, 200) ? body.version : '', check = link => { if (!version && !body.more) refuseKnown(link) }
    check(body.url)
    const recipe = await imp.fromUrl(body.url, version, check)
    if (body.more && !version && !(recipe.versions?.length > 1)) refuseKnown(body.url) // looked for another version, but there is none
    return recipe
  }
  if (isText(body?.text, 50_000) && body.text.trim()) return imp.fromText(body.text)
  if (Array.isArray(body?.images) && body.images.length && body.images.length <= 10 && body.images.every(i => isText(i, MAX_BODY))) return imp.fromImages(body.images)
  throw new UserError('Add a link, some text or up to 10 pictures.')
}

const digest = s => createHash('sha256').update(s).digest()

// Passwords are stored scrambled with scrypt, so nobody can read them back from the database.
const stretch = promisify(scrypt)
async function hashPassword(password) {
  const salt = randomBytes(16)
  return `${salt.toString('hex')}:${(await stretch(password, salt, 32)).toString('hex')}`
}
async function samePassword(password, stored) {
  const [salt, hash] = stored.split(':').map(h => Buffer.from(h, 'hex'))
  return timingSafeEqual(await stretch(password, salt, 32), hash)
}
const NOBODY = await hashPassword(randomBytes(16)) // an unknown name takes as long to refuse as a wrong password
const YEAR = 365 * 24 * 60 * 60

function checkPassword(password) {
  if (!isText(password, 200) || password.length < 8) throw new UserError('Choose a password of at least 8 characters.')
  return password
}

function openDatabase(dbPath) {
  const db = new DatabaseSync(dbPath)
  db.exec(`CREATE TABLE IF NOT EXISTS recipes (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL, image BLOB, created TEXT DEFAULT CURRENT_TIMESTAMP);
    -- The title is copied, so the list still reads well after a recipe is deleted.
    CREATE TABLE IF NOT EXISTS shopping (id INTEGER PRIMARY KEY, recipeId INTEGER NOT NULL, title TEXT NOT NULL, item TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE, password TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token BLOB PRIMARY KEY, userId INTEGER NOT NULL, created INTEGER NOT NULL DEFAULT (unixepoch()));
    CREATE TABLE IF NOT EXISTS favorites (userId INTEGER NOT NULL, recipeId INTEGER NOT NULL, PRIMARY KEY (userId, recipeId));
    CREATE TABLE IF NOT EXISTS invites (code BLOB PRIMARY KEY, created INTEGER NOT NULL DEFAULT (unixepoch()))`)
  // Databases from before there were accounts.
  for (const [table, column] of [['recipes', 'userId INTEGER'], ['recipes', 'shared INTEGER NOT NULL DEFAULT 0'], ['shopping', 'userId INTEGER']])
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === column.split(' ')[0])) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column}`)
  return db
}

export async function resetPassword(dbPath, name) {
  const db = openDatabase(dbPath)
  const user = db.prepare('SELECT id, name FROM users WHERE name = ?').get(name)
  const names = db.prepare('SELECT name FROM users').all().map(u => u.name)
  if (!user) return { names }
  const password = randomBytes(6).toString('hex')
  db.prepare('UPDATE users SET password = ? WHERE id = ?').run(await hashPassword(password), user.id)
  db.prepare('DELETE FROM sessions WHERE userId = ?').run(user.id)
  db.close()
  return { name: user.name, password }
}

// phone: the cookbook runs inside the Android or Mac app, for one person, so there is nothing to log in to.
// updates: { find, use } fetches a newer version and switches to it.
export function createApp({ dbPath, passcode = '', imp = importer, phone = false, store, people = PEOPLE, updates }) {
  const db = openDatabase(dbPath), like = db.prepare('INSERT OR IGNORE INTO favorites (userId, recipeId) VALUES (?, ?)')
  const keyFile = join(dirname(dbPath), 'ai-key')
  if (phone) {
    if (!db.prepare('SELECT 1 FROM users').get()) db.prepare("INSERT INTO users (name, password) VALUES ('You', ?)").run(NOBODY)
    if (existsSync(keyFile)) process.env.ANTHROPIC_API_KEY = readFileSync(keyFile, 'utf8')
  }
  const shareFile = join(dirname(dbPath), 'share-key')
  // Who uses this device: { code, id, name, key, ai, owner, names }. names: everyone's name by id. { out: true } after logging out.
  const profileFile = join(dirname(dbPath), 'profile.json')
  // A phone that loses power can leave a half-written file. It must not keep the app from opening.
  const readProfile = () => { try { return JSON.parse(readFileSync(profileFile, 'utf8')) } catch { return null } }
  const saveProfile = p => { writeFileSync(profileFile + '.new', JSON.stringify(p), { mode: 0o600, flush: true }); renameSync(profileFile + '.new', profileFile) }
  let profile = phone ? readProfile() : null, out = !!profile?.out
  if (out) profile = null
  let shareKey = phone && !out && existsSync(shareFile) ? readFileSync(shareFile, 'utf8') : ''
  function useProfile(p) {
    if (p !== profile) saveProfile(p)
    profile = p
    out = false
    shareKey = p.key
    if (!existsSync(keyFile)) process.env.ANTHROPIC_API_KEY = p.ai // a key filled in on this device goes first
  }
  async function openCode(code) {
    const res = await fetch(people, { signal: AbortSignal.timeout(30_000) }).catch(() => { throw new UserError('No connection. You need internet to log in.') })
    if (!res.ok) throw new UserError('The codes cannot be checked now. Try again later.')
    return unlock(await res.json(), code)
  }
  // Someone who logs out leaves everything in a file of their own on this device, also what is not online: favorites, the shopping list and changes made without internet.
  const TABLES = ['recipes', 'favorites', 'shopping', 'synced'], shelf = id => join(dirname(dbPath), `person-${id}.db`)
  const empty = () => { for (const table of TABLES) db.exec(`DELETE FROM ${table}`) }
  function takeBack(id) {
    if (!existsSync(shelf(id))) return
    openDatabase(shelf(id)).close() // it may be from an older version
    db.prepare('ATTACH ? AS shelf').run(shelf(id))
    db.exec('BEGIN')
    try {
      empty()
      for (const table of TABLES) {
        const { names } = db.prepare('SELECT group_concat(name) AS names FROM pragma_table_info(?)').get(table)
        db.exec(`INSERT INTO ${table} (${names}) SELECT ${names} FROM shelf.${table}`)
      }
      db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e } finally { db.exec('DETACH shelf') }
    rmSync(shelf(id))
  }
  // The order matters: wherever this stops halfway, the next start finishes it or puts everything back.
  function logOut() {
    const { id } = profile
    db.exec('DELETE FROM community') // it can be fetched again
    rmSync(shelf(id) + '.new', { force: true })
    db.prepare('VACUUM INTO ?').run(shelf(id) + '.new')
    renameSync(shelf(id) + '.new', shelf(id))
    saveProfile({ out: true })
    profile = null
    out = true
    shareKey = ''
    if (!existsSync(keyFile)) delete process.env.ANTHROPIC_API_KEY
    empty()
  }
  if (profile) {
    useProfile(profile)
    // Keys that were replaced on the Mac, and new people, arrive by themselves.
    openCode(profile.code).then(p => { if (p && p.id === profile?.id && (p.key !== profile.key || p.ai !== profile.ai || p.name !== profile.name || JSON.stringify(p.names) !== JSON.stringify(profile.names))) { useProfile({ ...profile, ...p }); sync.run() } }).catch(() => {})
  }
  const sync = phone ? createSync({ db, userId: db.prepare('SELECT min(id) AS id FROM users').get().id, check: checkRecipe, key: () => shareKey, person: () => profile?.id ?? 'recipes', store }) : null
  if (out) empty()
  else if (profile) takeBack(profile.id)
  // A new app asks to log in. One from before there were profiles, with recipes or a key, keeps working without.
  const needsCode = () => out || !profile && !shareKey && !db.prepare('SELECT 1 FROM recipes').get()
  if (sync) sync.run()
  const timer = sync && setInterval(sync.run, 10 * 60_000).unref()
  const userCount = () => db.prepare('SELECT count(*) AS n FROM users').get().n

  // Ten wrong tries in a row block that name for 15 minutes.
  // shortcut: kept in memory, so a restart clears it; fine while only family can reach the app.
  const wrong = new Map()
  function checkTries(key) {
    const w = wrong.get(key)
    if (w?.count >= 10 && Date.now() - w.last < 15 * 60_000) throw new UserError('Too many wrong tries. Wait 15 minutes and try again.')
  }
  function failed(key, message) {
    const w = wrong.get(key)
    wrong.set(key, { count: w && Date.now() - w.last < 15 * 60_000 ? w.count + 1 : 1, last: Date.now() })
    throw new UserError(message)
  }

  const tokenOf = req => digest(req.headers.cookie?.match(/(?:^|;\s*)cookbook=([\w-]+)/)?.[1] ?? '')
  const userOf = req => phone ? db.prepare('SELECT id, name, 1 AS owner FROM users ORDER BY id').get() : db.prepare('SELECT users.id, name, users.id = (SELECT min(id) FROM users) AS owner FROM sessions JOIN users ON users.id = userId WHERE token = ? AND created > unixepoch() - ?').get(tokenOf(req), YEAR)
  function logIn(res, userId) {
    const token = randomBytes(32).toString('base64url')
    db.prepare('INSERT INTO sessions (token, userId) VALUES (?, ?)').run(digest(token), userId)
    res.setHeader('set-cookie', `cookbook=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${YEAR}`)
  }

  function allowed(req) {
    if (!passcode) return /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? '')
    const [, given = ''] = Buffer.from(req.headers.authorization?.replace(/^Basic /, '') ?? '', 'base64').toString().split(/:(.*)/s)
    return timingSafeEqual(digest(given), digest(passcode))
  }

  async function handle(req, res) {
    const json = (value, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
    // Phones fetch these three without the passcode when the app is added to the home screen.
    if (req.method === 'GET' && req.url === '/icon.png') return res.writeHead(200, { 'content-type': 'image/png' }).end(readFileSync(join(import.meta.dirname, 'icon.png')))
    if (req.method === 'GET' && req.url === '/title.ttf') return res.writeHead(200, { 'content-type': 'font/ttf', 'cache-control': 'max-age=31536000' }).end(readFileSync(join(import.meta.dirname, 'title.ttf')))
    if (req.method === 'GET' && req.url === '/manifest.json') return res.writeHead(200, { 'content-type': 'application/manifest+json' }).end(readFileSync(join(import.meta.dirname, 'manifest.json')))
    if (!allowed(req)) return res.writeHead(401, { 'www-authenticate': 'Basic realm="Recipes", charset="UTF-8"' }).end('Passcode needed')

    const { pathname, searchParams } = new URL(req.url, 'http://localhost')
    const route = `${req.method} ${pathname.replace(/\d+/, ':id')}`
    const id = Number(pathname.match(/\d+/)?.[0])
    const missing = () => json({ error: 'That recipe no longer exists.' }, 404)

    const user = userOf(req)
    // Whatever is added, changed or deleted goes to the other apps straight away.
    if (sync && req.method !== 'GET' && /^\/api\/(recipes|restore|shared)/.test(pathname)) res.on('finish', () => sync.run())

    switch (route) {
      case 'GET /':
        return res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': "default-src 'self' 'unsafe-inline'; img-src 'self' data: blob:",
        }).end(readFileSync(join(import.meta.dirname, 'index.html')))
      case 'GET /api/me':
        return json({ user: user ? { name: profile?.name ?? user.name, owner: !!user.owner, ...phone && { phone, profile: !!profile, needsCode: needsCode(), mac: process.env.MAC === '1', ...process.env.WEB === '1' && { web: true }, share: sync.state(), key: !!process.env.ANTHROPIC_API_KEY, version: process.env.VERSION ?? '' } } : null, first: !userCount() })
      case 'POST /api/signup': {
        const body = await readBody(req)
        const name = isText(body?.name, 40) ? body.name.trim() : ''
        if (!name) throw new UserError('Fill in a name of at most 40 characters.')
        const password = await hashPassword(checkPassword(body.password))
        // Nothing below waits, so two people cannot use the same code or both become the first.
        const first = !userCount()
        const code = digest(String(body.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, ''))
        if (!first) {
          checkTries('code:')
          if (!db.prepare('SELECT 1 FROM invites WHERE code = ? AND created > unixepoch() - 7 * 86400').get(code)) failed('code:', 'That invitation code is wrong, used or older than a week. Ask for a new one.')
        }
        if (db.prepare('SELECT 1 FROM users WHERE name = ?').get(name)) throw new UserError('That name is taken. Choose another one.')
        const id = Number(db.prepare('INSERT INTO users (name, password) VALUES (?, ?)').run(name, password).lastInsertRowid)
        db.prepare('DELETE FROM invites WHERE code = ?').run(code)
        // Whatever was saved before there were accounts goes to the first one.
        if (first) for (const table of ['recipes', 'shopping']) db.prepare(`UPDATE ${table} SET userId = ? WHERE userId IS NULL`).run(id)
        logIn(res, id)
        return json({ name }, 201)
      }
      case 'POST /api/login': {
        const { name, password } = await readBody(req) ?? {}
        if (!isText(name, 40) || !isText(password, 200)) throw new UserError('Fill in your name and password.')
        const key = 'name:' + name.trim().toLowerCase()
        checkTries(key)
        const found = db.prepare('SELECT id, password FROM users WHERE name = ?').get(name.trim())
        if (!await samePassword(password, found?.password ?? NOBODY) || !found) failed(key, 'That name or password is not right.')
        wrong.delete(key)
        logIn(res, found.id)
        return json({})
      }
    }
    if (!user || out && pathname !== '/api/profile') return json({ error: 'Log in first.' }, 401)
    // Other people's recipes can be seen when shared, but only the owner can change them.
    const visible = '(userId = ? OR shared = 1)'
    // A page can hold several versions of a dish. With a title, only that version counts as the same recipe.
    const known = (link, title) => link ? db.prepare("SELECT id, json_extract(data, '$.title') AS title, json_extract(data, '$.sourceUrl') AS link FROM recipes WHERE userId = ? AND link != ''").all(user.id)
      .find(r => importer.linkKey(r.link) === importer.linkKey(link) && (title === undefined || r.title.toLowerCase() === title.toLowerCase())) : undefined
    const refuseKnown = (link, title) => {
      const r = known(link, title)
      if (r) throw Object.assign(new UserError(`You already have this recipe: ${r.title}.`), { recipe: { id: r.id, more: !importer.isVideo(r.link) } })
    }

    switch (route) {
      case 'PUT /api/key': {
        if (!phone) return json({ error: 'Not found.' }, 404)
        const { key } = await readBody(req) ?? {}
        if (!isText(key, 300) || !/^sk-ant-[\w-]+$/.test(key.trim())) throw new UserError('That is not a Claude API key. It starts with sk-ant-')
        writeFileSync(keyFile, key.trim(), { mode: 0o600 })
        process.env.ANTHROPIC_API_KEY = key.trim()
        return json({})
      }
      case 'PUT /api/share-key': {
        if (!phone) return json({ error: 'Not found.' }, 404)
        const { key } = await readBody(req) ?? {}
        if (!isText(key, 300) || !/^github_pat_\w+$/.test(key.trim())) throw new UserError('That is not the right kind of key. It starts with github_pat_')
        shareKey = key.trim()
        writeFileSync(shareFile, shareKey, { mode: 0o600 })
        return json({})
      }
      case 'POST /api/profile': {
        if (!phone) return json({ error: 'Not found.' }, 404)
        const { code } = await readBody(req) ?? {}
        checkTries('profile:')
        const found = isText(code, 40) ? await openCode(code) : null
        if (!found) failed('profile:', 'That password is not right. Check it and try again.')
        wrong.delete('profile:')
        await sync.alone(async () => {
          if (profile ? profile.id !== found.id : found.id !== 'recipes' && sync.used()) throw new UserError(`${profile?.name ?? found.owner} is still using this device. Log in as ${profile?.name ?? found.owner} first, and then log out under Settings.`)
          const before = shareKey
          shareKey = found.key
          await sync.look(found.id).catch(e => { shareKey = before; throw e }) // the key has to work
          useProfile({ ...found, code })
          takeBack(found.id)
        })
        return json({})
      }
      // What everyone else has and this person does not. With ?now it answers with what was fetched before.
      case 'GET /api/community': {
        if (!phone) return json({ error: 'Not found.' }, 404)
        let error = ''
        if (!searchParams.has('now')) try { await sync.alone(sync.gather) } catch (e) { if (!(e instanceof UserError)) throw e; error = e.message }
        // The same recipe is often in more than one cookbook, so it is shown once.
        const marks = r => [r.sourceUrl && `${importer.linkKey(r.sourceUrl)} ${r.title.toLowerCase()}`, r.ingredients.length && JSON.stringify([r.sourceUrl, r.ingredients])].filter(Boolean)
        const seen = new Set(db.prepare('SELECT data FROM recipes WHERE userId = ?').all(user.id).flatMap(r => marks(JSON.parse(r.data))))
        const recipes = sync.others().filter(r => { const mine = marks(r), is = mine.some(m => seen.has(m)); mine.forEach(m => seen.add(m)); return !is })
        return json({ recipes: recipes.map(r => ({ ...r, by: profile?.names?.[r.who] ?? '' })), error })
      }
      case 'GET /api/community/image': {
        const image = phone && sync.photo(searchParams.get('from') ?? '', searchParams.get('recipe') ?? '')
        return image ? res.writeHead(200, { 'content-type': 'image/jpeg', 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' }).end(image) : missing()
      }
      // A recipe someone sent a link to: GET shows it, POST copies it.
      case 'GET /api/shared': case 'POST /api/shared': {
        if (!phone) return json({ error: 'Not found.' }, 404)
        const [from, uid] = [searchParams.get('from'), searchParams.get('recipe')]
        if (!/^[a-z0-9]{1,40}$/.test(from) || !/^[\w-]{1,60}$/.test(uid)) throw new UserError('That link is not complete. Ask for a new one.')
        if (req.method === 'POST') await readBody(req)
        if (!shareKey) throw new UserError('Log in first, under Settings.')
        const recipe = await sync.borrow(from, uid)
        if (!recipe) throw new UserError('This recipe is no longer there.')
        return json(req.method === 'POST' ? { id: known(recipe.sourceUrl, recipe.title)?.id ?? sync.keep(recipe) } : { ...recipe, by: profile?.names?.[from] ?? '' })
      }
      case 'GET /api/recipes/:id/link': {
        if (!phone) return json({ error: 'Not found.' }, 404)
        if (!db.prepare('SELECT 1 FROM recipes WHERE id = ?').get(id)) return missing()
        if (!sync.uidOf(id)) await sync.run()
        if (!sync.uidOf(id)) throw new UserError(sync.state().error || 'Log in first, under Settings.')
        return json({ url: `${SHARE_PAGE}#${profile?.id ?? 'recipes'}/${sync.uidOf(id)}` })
      }
      case 'POST /api/sync':
        await readBody(req)
        if (!phone) return json({ error: 'Not found.' }, 404)
        return json({ ...await sync.run(), ...sync.state() })
      case 'POST /api/update': {
        await readBody(req)
        if (!updates) return json({ error: 'Not found.' }, 404)
        const version = await updates.find()
        if (version) res.on('finish', () => updates.use(version))
        return json({ version })
      }
      case 'GET /api/backup': {
        const recipes = db.prepare('SELECT data, image, id IN (SELECT recipeId FROM favorites WHERE userId = recipes.userId) AS favorite FROM recipes WHERE userId = ? ORDER BY id').all(user.id)
          .map(r => ({ ...JSON.parse(r.data), image: r.image ? Buffer.from(r.image).toString('base64') : '', favorite: !!r.favorite }))
        return res.writeHead(200, { 'content-type': 'application/json', 'content-disposition': `attachment; filename="cookbook-backup-${new Date().toISOString().slice(0, 10)}.json"` }).end(JSON.stringify({ cookbook: 1, recipes }))
      }
      case 'POST /api/restore': {
        const body = await readBody(req, MAX_BACKUP)
        if (body?.cookbook !== 1 || !Array.isArray(body.recipes)) throw new UserError('That file is not a cookbook backup.')
        const recipes = body.recipes.map(r => [JSON.stringify(checkRecipe(r)), isText(r.image, MAX_BODY) && r.image ? Buffer.from(r.image, 'base64') : null, r.favorite === true])
        // A recipe that is already here is not added again. It only takes over the name, dish type and photo, so notes made since are kept.
        const renew = db.prepare(`UPDATE recipes SET data = json_set(data, '$.title', json_extract(:data, '$.title'), '$.dish', json_extract(:data, '$.dish')), image = coalesce(:image, image) WHERE userId = :user AND ${SAME} RETURNING id`), add = db.prepare('INSERT INTO recipes (data, image, userId) VALUES (?, ?, ?)')
        let added = 0
        db.exec('BEGIN')
        try {
          for (const [data, image, favorite] of recipes) {
            let id = renew.get({ data, image, user: user.id })?.id
            if (!id) { id = add.run(data, image, user.id).lastInsertRowid; added++ }
            if (favorite) like.run(user.id, id)
          }
          db.exec('COMMIT')
        } catch (e) { db.exec('ROLLBACK'); throw e }
        return json({ added, skipped: recipes.length - added }, 201)
      }
      case 'POST /api/logout':
        if (phone) {
          await sync.run() // without internet the changes wait on this device
          await sync.alone(() => profile && logOut())
          return json({})
        }
        db.prepare('DELETE FROM sessions WHERE token = ?').run(tokenOf(req))
        return json({})
      case 'PUT /api/password': {
        const { current, password } = await readBody(req) ?? {}
        const key = 'name:' + user.name.toLowerCase()
        checkTries(key)
        if (!isText(current, 200) || !await samePassword(current, db.prepare('SELECT password FROM users WHERE id = ?').get(user.id).password)) failed(key, 'Your current password is not right.')
        db.prepare('UPDATE users SET password = ? WHERE id = ?').run(await hashPassword(checkPassword(password)), user.id)
        db.prepare('DELETE FROM sessions WHERE userId = ? AND token != ?').run(user.id, tokenOf(req)) // other devices must log in again
        return json({})
      }
      case 'POST /api/invites': {
        if (!user.owner) return json({ error: 'Only the first account can invite people.' }, 403)
        const code = Array.from({ length: 8 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[randomInt(31)]).join('')
        db.prepare('INSERT INTO invites (code) VALUES (?)').run(digest(code))
        return json({ code: `${code.slice(0, 4)}-${code.slice(4)}` }, 201)
      }
      case 'GET /api/recipes':
        return json(db.prepare(`SELECT recipes.id, data, length(image) AS imageSize, shared, userId, name, recipes.id IN (SELECT recipeId FROM favorites WHERE userId = ?) AS favorite FROM recipes LEFT JOIN users ON users.id = userId WHERE ${visible} ORDER BY recipes.id DESC`).all(user.id, user.id)
          .map(r => ({ ...JSON.parse(r.data), id: r.id, imageSize: r.imageSize ?? 0, shared: !!r.shared, favorite: !!r.favorite, by: r.userId === user.id ? '' : r.name })))
      case 'POST /api/recipes': {
        const body = await readBody(req)
        const recipe = checkRecipe(body), image = isText(body.image, MAX_BODY) && body.image ? Buffer.from(body.image, 'base64') : null
        refuseKnown(recipe.sourceUrl, body.more ? recipe.title : undefined)
        const { lastInsertRowid } = db.prepare('INSERT INTO recipes (data, image, userId) VALUES (?, ?, ?)').run(JSON.stringify(recipe), image, user.id)
        return json({ id: Number(lastInsertRowid) }, 201)
      }
      case 'PUT /api/recipes/:id': {
        const body = await readBody(req)
        const recipe = checkRecipe(body)
        if (isText(body.image, MAX_BODY) && body.image) db.prepare('UPDATE recipes SET image = ? WHERE id = ? AND userId = ?').run(Buffer.from(body.image, 'base64'), id, user.id)
        return db.prepare('UPDATE recipes SET data = ? WHERE id = ? AND userId = ?').run(JSON.stringify(recipe), id, user.id).changes ? json({ id }) : missing()
      }
      case 'POST /api/recipes/:id/shorten': {
        await readBody(req)
        const row = db.prepare('SELECT data FROM recipes WHERE id = ? AND userId = ?').get(id, user.id)
        if (!row) return missing()
        const steps = await imp.shorten(JSON.parse(row.data))
        // Only if nobody changed the recipe while the AI was busy.
        const { changes } = db.prepare("UPDATE recipes SET data = json_set(data, '$.steps', json(?)) WHERE id = ? AND data = ?").run(JSON.stringify(steps), id, row.data)
        return changes ? json({ steps }) : json({ error: 'This recipe was changed in the meantime.' }, 409)
      }
      case 'PUT /api/recipes/:id/shared':
        return db.prepare('UPDATE recipes SET shared = ? WHERE id = ? AND userId = ?').run((await readBody(req))?.shared ? 1 : 0, id, user.id).changes ? json({ id }) : missing()
      case 'PUT /api/recipes/:id/favorite': {
        if (!db.prepare(`SELECT 1 FROM recipes WHERE id = ? AND ${visible}`).get(id, user.id)) return missing()
        if ((await readBody(req))?.favorite) like.run(user.id, id)
        else db.prepare('DELETE FROM favorites WHERE userId = ? AND recipeId = ?').run(user.id, id)
        return json({ id })
      }
      case 'DELETE /api/recipes/:id':
        return db.prepare('DELETE FROM recipes WHERE id = ? AND userId = ?').run(id, user.id).changes ? json({ id }) : missing()
      case 'GET /api/recipes/:id/image': {
        const row = db.prepare(`SELECT image FROM recipes WHERE id = ? AND ${visible}`).get(id, user.id)
        return row?.image ? res.writeHead(200, { 'content-type': 'image/jpeg', 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' }).end(row.image) : missing()
      }
      case 'GET /api/shopping':
        return json(db.prepare('SELECT id, recipeId, title, item, done FROM shopping WHERE userId = ? ORDER BY id').all(user.id).map(i => ({ ...i, done: !!i.done })))
      case 'POST /api/shopping': {
        const { recipeId, items } = await readBody(req) ?? {}
        const row = Number.isInteger(recipeId) && db.prepare(`SELECT data FROM recipes WHERE id = ? AND ${visible}`).get(recipeId, user.id)
        if (!row) return missing()
        // With items it is the recalculated recipe, which replaces what was on the list.
        if (items !== undefined && !(Array.isArray(items) && items.length <= 200 && items.every(i => typeof i === 'string' && i.trim() && i.length <= 1000))) return json({ error: 'That is not a list of ingredients.' }, 400)
        if (items) db.prepare('DELETE FROM shopping WHERE recipeId = ? AND userId = ?').run(recipeId, user.id)
        // Adding a recipe twice, for example from two phones, keeps the first one and its ticks.
        if (!db.prepare('SELECT 1 FROM shopping WHERE recipeId = ? AND userId = ?').get(recipeId, user.id)) {
          const { title, ingredients } = JSON.parse(row.data)
          const add = db.prepare('INSERT INTO shopping (recipeId, title, item, userId) VALUES (?, ?, ?, ?)')
          for (const i of items ?? ingredients) add.run(recipeId, title, i.replace(/\s*\(amount not given\)\s*$/, ''), user.id)
        }
        return json({ recipeId }, 201)
      }
      case 'PUT /api/shopping/:id':
        return db.prepare('UPDATE shopping SET done = ? WHERE id = ? AND userId = ?').run((await readBody(req))?.done ? 1 : 0, id, user.id).changes ? json({ id }) : json({ error: 'That item is no longer on the list.' }, 404)
      case 'DELETE /api/shopping/done':
        db.prepare('DELETE FROM shopping WHERE done = 1 AND userId = ?').run(user.id)
        return json({})
      case 'DELETE /api/shopping/recipe/:id':
        db.prepare('DELETE FROM shopping WHERE recipeId = ? AND userId = ?').run(id, user.id)
        return json({})
      case 'POST /api/photos':
        return json({ photos: await imp.photosFrom((await readBody(req))?.url) })
      case 'POST /api/import':
        return json(await importRecipe(await readBody(req), imp, refuseKnown))
      default:
        return json({ error: 'Not found.' }, 404)
    }
  }

  const server = createServer((req, res) => handle(req, res).catch(e => {
    const signIn = e instanceof Anthropic.AuthenticationError || /authentication method|api.?key/i.test(e.message)
    const message = e instanceof UserError ? e.message
      : signIn ? phone ? 'The AI key is missing or wrong. Fill it in under Settings.' : 'The Claude API key is missing or wrong. Add it to the .env file and restart the app.'
      : e instanceof Anthropic.RateLimitError ? 'Too many imports at once. Wait a minute and try again.'
      : e instanceof Anthropic.APIError ? `The AI service returned an error: ${e.message}`
      : 'Something went wrong. The Terminal window has the details.'
    if (!(e instanceof UserError)) console.error(e)
    if (!res.headersSent) res.writeHead(e instanceof UserError ? 400 : 500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: message, recipe: e.recipe }))
  }))
  // Lets go of the port and the recipes, so another version can take over.
  server.stop = async () => {
    await new Promise(done => { server.close(done); server.closeAllConnections() })
    clearInterval(timer)
    await sync?.alone(() => {})
    db.close()
  }
  return server
}

export async function start() {
  const passcode = process.env.PASSCODE ?? '', phone = process.env.PHONE === '1'
  const port = Number(process.env.PORT) || 4321
  const dataDir = process.env.DATA_DIR || join(import.meta.dirname, 'data')
  mkdirSync(dataDir, { recursive: true })
  const dbPath = join(dataDir, 'recipes.db')
  if (process.argv[2] === 'reset-password') {
    const { name, password, names } = await resetPassword(dbPath, process.argv.slice(3).join(' '))
    console.log(password ? `New password for ${name}: ${password}\nLog in with it, then change it under Settings.` : `Say whose password to reset. Accounts: ${names.join(', ') || 'none yet'}`)
    return
  }
  // The phone and Mac apps start this from phone.js, next to a folder with newer versions.
  const starter = process.argv[1], versions = join(dirname(starter), 'updates')
  const updates = phone && process.env.VERSION ? {
    async find() {
      const { update } = await import(pathToFileURL(starter))
      await update(dirname(starter)).catch(e => { console.error(e); throw new UserError('Could not get the update. Check your internet and try again.') })
      const current = join(versions, 'current'), version = existsSync(current) ? readFileSync(current, 'utf8').trim() : ''
      return version > process.env.VERSION ? version : '' // it may have been fetched earlier
    },
    async use(version) {
      try {
        const next = await import(pathToFileURL(join(versions, version, 'server.js')))
        await app.stop()
        process.env.VERSION = version
        await next.start()
      } catch (e) { console.error(e); process.exit(1) } // the app starts it again
    },
  } : undefined
  const app = createApp({ dbPath, passcode, phone, updates })
  app.listen(port, passcode && !phone ? '0.0.0.0' : '127.0.0.1', () => {
    if (phone) return console.log('@ready')
    console.log(`On this Mac: http://localhost:${port}`)
    if (passcode) for (const a of Object.values(networkInterfaces()).flat()) if (a.family === 'IPv4' && !a.internal) console.log(`On your Wi-Fi: http://${a.address}:${port}`)
  })
}

if (import.meta.main) await start()
