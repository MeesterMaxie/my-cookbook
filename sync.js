// Keeps the recipes of one person equal on all their devices, through a private storage on GitHub: a folder per person, with one file per recipe.
import { createHash, randomUUID } from 'node:crypto'
import { UserError } from './importer.js'

export const STORE = 'https://api.github.com/repos/MeesterMaxie/my-cookbook-recipes'
const FIELDS = ['title', 'category', 'dish', 'servings', 'time', 'ingredients', 'steps', 'notes', 'sourceUrl']
const [url, ingredients, steps] = ['sourceUrl', 'ingredients', 'steps'].map(f => `json_extract(data, '$.${f}') IS json_extract(:data, '$.${f}')`)
// The same recipe as :data. The steps may have been shortened somewhere, so they only count when there are no ingredients to go by.
export const SAME = `${url} AND ${ingredients} AND (json_array_length(data, '$.ingredients') > 0 OR ${steps})`

class Problem extends UserError {}
// The first person has the folder from before there were profiles.
const folderOf = person => person === 'recipes' ? person : `people/${person}`

// check: throws when a recipe from the storage is not valid. key: gives the GitHub key, or '' while sharing is off. person: gives whose folder it is.
export function createSync({ db, userId, check, key, person = () => 'recipes', store = STORE }) {
  // sha: the version in the storage that this app has. was: the one before it, because GitHub sometimes still shows that for a moment.
  // hash: the recipe here at that time, so a difference means it was changed here. recipeId is empty once it is deleted everywhere.
  db.exec('CREATE TABLE IF NOT EXISTS synced (uid TEXT PRIMARY KEY, recipeId INTEGER UNIQUE, sha TEXT NOT NULL, was TEXT, hash TEXT)')
  const linkOf = db.prepare('SELECT * FROM synced WHERE uid = ?')
  const link = db.prepare('INSERT INTO synced (uid, recipeId, sha, hash) VALUES (:uid, :recipeId, :sha, :hash) ON CONFLICT (uid) DO UPDATE SET recipeId = :recipeId, was = sha, sha = :sha, hash = :hash')
  const row = db.prepare('SELECT data, image FROM recipes WHERE id = ? AND userId = ?')
  const twin = db.prepare(`SELECT id FROM recipes WHERE userId = :user AND id NOT IN (SELECT recipeId FROM synced WHERE recipeId IS NOT NULL)
    AND ${SAME} AND (coalesce(json_extract(data, '$.notes'), '') IN ('', json_extract(:data, '$.notes')) OR json_extract(:data, '$.notes') = '')`)

  const hashOf = r => createHash('sha256').update(JSON.stringify([...FIELDS.map(f => r[f] ?? ''), r.image])).digest('hex')
  function read(id) {
    const found = id && row.get(id, userId)
    if (!found) return null
    const recipe = { ...JSON.parse(found.data), image: found.image ? Buffer.from(found.image).toString('base64') : '' }
    return { recipe, hash: hashOf(recipe) }
  }
  function write(id, { image, ...recipe }) {
    const data = JSON.stringify(recipe), picture = image ? Buffer.from(image, 'base64') : null
    if (!id) return Number(db.prepare('INSERT INTO recipes (data, image, userId) VALUES (?, ?, ?)').run(data, picture, userId).lastInsertRowid)
    db.prepare('UPDATE recipes SET data = ?, image = ? WHERE id = ?').run(data, picture, id)
    return id
  }

  async function github(path, options = {}) {
    const res = await fetch(store + path, { ...options, headers: { authorization: `Bearer ${key()}`, accept: 'application/vnd.github+json', 'user-agent': 'my-cookbook', ...options.headers }, signal: AbortSignal.timeout(60_000) })
      .catch(() => { throw new Problem('No connection to GitHub. Recipes are shared as soon as there is one.') })
    if (res.ok || [409, 422].includes(res.status)) return res
    if (res.status === 401) throw new Problem('The sharing key is wrong or no longer works. Fill in a new one.')
    if (res.status === 429 || res.headers.get('retry-after') || res.headers.get('x-ratelimit-remaining') === '0') throw new Problem('GitHub asks to wait a while. The app tries again by itself.')
    if (res.status === 403) throw new Problem('The sharing key may look at recipes, but not change them. Give it “Contents: Read and write” on GitHub.')
    if (res.status === 404) throw new Problem('The sharing key does not open the recipe storage. Check that it is made for my-cookbook-recipes.')
    throw new Problem(`GitHub has a problem (${res.status}). The app tries again by itself.`)
  }

  // Puts one version from the storage in this cookbook. Nothing in here waits, so no change can come in between.
  function receive(uid, sha, file) {
    const known = linkOf.get(uid), mine = read(known?.recipeId)
    const changed = mine && mine.hash !== known.hash
    if (file.deleted === true) {
      // A recipe that was changed here in the meantime is kept, and goes back to the storage as a new one.
      if (mine && !changed) db.prepare('DELETE FROM recipes WHERE id = ?').run(known.recipeId)
      return link.run({ uid, recipeId: null, sha, hash: null })
    }
    const recipe = { ...check(file), image: typeof file.image === 'string' ? file.image : '' }, hash = hashOf(recipe)
    if (mine && (!changed || mine.hash === hash)) return link.run({ uid, recipeId: write(known.recipeId, recipe), sha, hash })
    // Changed in two places at once: both versions are kept.
    const id = known ? null : twin.get({ user: userId, data: JSON.stringify(recipe) })?.id
    const old = read(id)?.recipe
    link.run({ uid, recipeId: write(id, old ? { ...recipe, notes: recipe.notes || old.notes || '', image: recipe.image || old.image } : recipe), sha, hash })
  }

  async function send(uid, sha, content, message) {
    // The time makes every version different, also when a change is undone.
    const body = JSON.stringify({ message, sha, content: Buffer.from(JSON.stringify({ ...content, saved: new Date().toISOString() }, null, 1)).toString('base64') })
    const res = await github(`/contents/${folderOf(person())}/${uid}.json`, { method: 'PUT', body, headers: { 'content-type': 'application/json' } })
    return res.ok ? (await res.json()).content.sha : null // null: someone else was first
  }

  // The recipes in someone's folder, as uid and version.
  async function look(who) {
    const { tree } = await (await github('/git/trees/main?recursive=1')).json()
    if (!Array.isArray(tree)) throw new Problem('The recipe storage on GitHub is empty or damaged.')
    const folder = folderOf(who) + '/'
    return new Map(tree.filter(f => f.path.startsWith(folder) && /^[\w-]+\.json$/.test(f.path.slice(folder.length))).map(f => [f.path.slice(folder.length, -5), f.sha]))
  }
  const open = async sha => (await github(`/git/blobs/${sha}`, { headers: { accept: 'application/vnd.github.raw+json' } })).text()
  // Recipes from someone else's folder, to copy. All of them, or only the one with this uid.
  async function borrow(who, uid) {
    const found = [...await look(who)].filter(([u]) => !uid || u === uid), recipes = []
    for (let i = 0; i < found.length; i += 4) for (const text of await Promise.all(found.slice(i, i + 4).map(([, sha]) => open(sha)))) {
      try { const file = JSON.parse(text); if (file.deleted !== true) recipes.push({ ...check(file), image: typeof file.image === 'string' ? file.image : '' }) } catch (e) { console.error('A recipe that cannot be copied is skipped:', e.message) }
    }
    return recipes
  }
  // Puts copies in this cookbook, all or none. What is already here stays as it is. Returns their ids.
  function keep(recipes) {
    const same = db.prepare(`SELECT id FROM recipes WHERE userId = :user AND ${SAME}`)
    db.exec('BEGIN')
    try {
      const ids = recipes.map(r => { const { image, ...rest } = r; return same.get({ user: userId, data: JSON.stringify(rest) })?.id ?? write(0, r) })
      db.exec('COMMIT')
      return ids
    } catch (e) { db.exec('ROLLBACK'); throw e }
  }
  const uidOf = id => db.prepare('SELECT uid FROM synced WHERE recipeId = ?').get(id)?.uid

  // Returns whether everything is equal now, or another round is needed.
  async function round(state) {
    const there = await look(person())

    const news = [...there].filter(([uid, sha]) => { const known = linkOf.get(uid); return !known || (sha !== known.sha && sha !== known.was) })
    for (let i = 0; i < news.length; i += 4) {
      const files = await Promise.all(news.slice(i, i + 4).map(async ([, sha]) => open(sha)))
      files.forEach((text, n) => {
        const [uid, sha] = news[i + n]
        db.exec('BEGIN')
        try { receive(uid, sha, JSON.parse(text)); db.exec('COMMIT'); state.changed = true } catch (e) { db.exec('ROLLBACK'); console.error(`Recipe ${uid} from the storage is skipped:`, e.message) }
      })
    }

    // A file that is missing in the storage never deletes anything here: it is sent again. Only a "deleted" mark does.
    let equal = true
    for (const { id, uid: known } of db.prepare('SELECT id, uid FROM recipes LEFT JOIN synced ON recipeId = id WHERE userId = ? ORDER BY id').all(userId)) {
      const mine = read(id), at = known && linkOf.get(known), uid = known ?? randomUUID()
      if (!mine || (at && there.has(uid) && at.hash === mine.hash)) continue
      const sha = await send(uid, there.has(uid) ? at?.sha : undefined, mine.recipe, `${known ? 'Change' : 'Add'} ${mine.recipe.title}`)
      if (sha) link.run({ uid, recipeId: id, sha, hash: mine.hash }); else equal = false
    }
    for (const { uid, sha } of db.prepare('SELECT uid, sha FROM synced WHERE recipeId IS NOT NULL AND recipeId NOT IN (SELECT id FROM recipes)').all()) {
      const gone = await send(uid, there.has(uid) ? sha : undefined, { deleted: true }, 'Delete a recipe')
      if (gone) link.run({ uid, recipeId: null, sha: gone, hash: null }); else equal = false
    }
    return equal
  }

  const state = { busy: false, last: 0, error: '' }
  async function go() {
    const result = { changed: false }
    if (!key()) return result
    state.busy = true
    try {
      for (let tries = 1; !await round(result) && tries < 4; tries++) await new Promise(done => setTimeout(done, 1000 * tries))
      Object.assign(state, { last: Date.now(), error: '' })
    } catch (e) {
      if (!(e instanceof Problem)) console.error(e)
      state.error = e instanceof Problem ? e.message : 'Sharing did not work this time. The app tries again by itself.'
    }
    state.busy = false
    return result
  }
  // One at a time. Whoever asks while it is busy waits for the next one, which has their change.
  let running = Promise.resolve(), next = null
  const run = () => next ??= running = running.then(() => { next = null; return go() })
  // Does something while no round is busy, because a round belongs to one person.
  const alone = change => { const done = running.then(change); running = done.catch(() => {}); return done }
  return { run, alone, look, borrow, keep, uidOf, used: () => !!db.prepare('SELECT 1 FROM synced').get(), state: () => ({ on: !!key(), ...state }) }
}
