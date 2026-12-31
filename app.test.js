import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { checkUrl, isVideo, linkKey, lostFigures, publicLookup, readPage, squareAround, withWarnings } from './importer.js'
import { toMetric } from './metric.js'
import { update } from './phone/phone.js'
import { checkRecipe, createApp, resetPassword } from './server.js'
import { lock, newCode, unlock } from './people.js'
import { createSync } from './sync.js'

const recipe = { title: ' Soup ', category: 'Dinner', dish: 'Soup', servings: '2', time: '', ingredients: ['1 leek', 'salt (amount not given)'], steps: ['Boil.'], notes: '', sourceUrl: '', image: Buffer.from('jpg').toString('base64') }

async function start(t, options = {}) {
  const app = createApp({ dbPath: ':memory:', ...options })
  await new Promise(r => app.listen(0, '127.0.0.1', r))
  t.after(() => app.close())
  const base = `http://127.0.0.1:${app.address().port}`
  const as = (cookie = '') => (method, path, body, headers = { 'content-type': 'application/json' }) => fetch(base + path, { method, headers: { cookie, ...headers }, body: body && JSON.stringify(body) })
  const enter = async (path, body) => as((await as()('POST', path, body)).headers.get('set-cookie')?.split(';')[0])
  return Object.assign(options.passcode || options.empty ? as() : await enter('/api/signup', { name: 'Ann', password: 'test-password-1' }), { guest: as(), enter })
}

test('only real web addresses are opened, and never the home network', async () => {
  for (const ok of ['https://www.tiktok.com/@a/video/1', 'https://www.example.com/recipes/cake']) checkUrl(ok)
  for (const bad of ['http://127.0.0.1:4321/', 'http://2130706433/', 'http://[::1]/', 'file:///etc/passwd', '--exec=x', ''])
    assert.throws(() => checkUrl(bad), /link does not work/)
  await assert.rejects(new Promise((ok, no) => publicLookup('localhost', {}, e => e ? no(e) : ok())), /private address/)
  assert.ok(isVideo('https://vm.tiktok.com/x') && isVideo('https://youtu.be/x'))
  assert.ok(!isVideo('https://eviltiktok.com/') && !isVideo('https://tiktok.com.evil.io/'))
})

test('a web page is cut down to its recipe', () => {
  const data = { '@graph': [{ '@type': ['Recipe'], name: 'Soup', image: { url: '/soup.jpg?a=1&amp;b=2' }, recipeIngredient: ['1 leek'], recipeInstructions: [{ '@type': 'HowToSection', name: 'Base', itemListElement: [{ text: 'Boil.' }] }], review: 'LONG REVIEW' }] }
  const full = readPage(`<p>My life story</p><script type="application/ld+json">${JSON.stringify(data)}</script>`, 'https://a.com/x')
  assert.match(full.content, /1 leek.*Boil\./)
  assert.doesNotMatch(full.content, /life story|REVIEW/)
  assert.deepEqual(full.images, ['https://a.com/soup.jpg?a=1&b=2'])
  // Without complete data the readable text is used, and broken data is no problem.
  const plain = readPage('<script type="application/ld+json">{oops</script><nav>Menu</nav><h1>Soup</h1><li>1&nbsp;leek</li><script>track()</script>' + 'x'.repeat(50_000), 'https://a.com/x')
  assert.match(plain.content, /^Soup\n1 leek/)
  assert.equal(plain.content.length, 30_000)
})

test('a photo is cut to a square around the dish, inside the picture', () => {
  const near = (box, x, y, size) => [box.x - x, box.y - y, box.size - size].forEach(d => assert.ok(Math.abs(d) < .002, JSON.stringify(box)))
  near(squareAround({ left: 400, top: 200, right: 600, bottom: 500 }, .5), .394, .138, .212)
  near(squareAround({ left: 900, top: 800, right: 1000, bottom: 1000 }, .5), .894, .788, .106)
  near(squareAround({ left: 0, top: 0, right: 1000, bottom: 1000 }, .5), .25, 0, .5)
  assert.equal(squareAround({ left: 500, top: 500, right: 500, bottom: 500 }, .5), null)
})

test('a recipe can be saved, changed and deleted', async t => {
  const call = await start(t)
  const { id } = await (await call('POST', '/api/recipes', recipe)).json()
  assert.equal(await (await call('GET', `/api/recipes/${id}/image`)).text(), 'jpg')
  assert.equal((await call('PUT', `/api/recipes/${id}`, { ...recipe, title: 'Stew', image: '' })).status, 200)
  const [saved] = await (await call('GET', '/api/recipes')).json()
  assert.equal(saved.title, 'Stew')
  assert.equal(saved.category, 'Dinner')
  assert.equal(saved.dish, 'Soup')
  assert.equal(saved.imageSize, 3, 'editing keeps the picture')
  await call('PUT', `/api/recipes/${id}`, { ...recipe, image: Buffer.from('new').toString('base64') })
  assert.equal(await (await call('GET', `/api/recipes/${id}/image`)).text(), 'new')
  assert.equal((await call('DELETE', `/api/recipes/${id}`)).status, 200)
  assert.equal((await call('PUT', `/api/recipes/${id}`, recipe)).status, 404)
})

test('a recipe goes on the shopping list once and can be ticked off', async t => {
  const call = await start(t)
  const list = async () => (await call('GET', '/api/shopping')).json()
  const { id } = await (await call('POST', '/api/recipes', recipe)).json()
  const other = (await (await call('POST', '/api/recipes', { ...recipe, title: 'Stew' })).json()).id
  for (const recipeId of [id, id, other]) assert.equal((await call('POST', '/api/shopping', { recipeId })).status, 201)
  assert.deepEqual((await list()).map(i => [i.title, i.item, i.done]), [['Soup', '1 leek', false], ['Soup', 'salt', false], ['Stew', '1 leek', false], ['Stew', 'salt', false]])
  const [leek] = await list()
  await call('PUT', `/api/shopping/${leek.id}`, { done: true })
  assert.equal((await list())[0].done, true)
  await call('DELETE', '/api/shopping/done')
  assert.equal((await list()).length, 3)
  await call('DELETE', `/api/recipes/${id}`)
  assert.equal((await list()).length, 3, 'deleting a recipe keeps its shopping')
  await call('DELETE', `/api/shopping/recipe/${other}`)
  assert.deepEqual((await list()).map(i => i.title), ['Soup'])
  for (const items of [['2 leeks', 'salt'], ['4 leeks']]) await call('POST', '/api/shopping', { recipeId: other, items })
  assert.deepEqual((await list()).filter(i => i.recipeId === other).map(i => i.item), ['4 leeks']) // recalculated amounts replace the old ones
  assert.equal((await call('POST', '/api/shopping', { recipeId: other, items: [1] })).status, 400)
  for (const recipeId of [999, 'x', undefined]) assert.equal((await call('POST', '/api/shopping', { recipeId })).status, 404)
})

test('bad recipes and non-JSON posts are refused', async t => {
  const call = await start(t)
  assert.equal(checkRecipe({ ...recipe, category: 'Snack' }).category, 'Snack') // from before that meal was removed
  assert.equal(checkRecipe({ ...recipe, category: 'Lunch' }).category, 'Breakfast')
  for (const bad of [{ ...recipe, title: ' ' }, { ...recipe, steps: 'Boil' }, { ...recipe, category: 'Brunch' }, { ...recipe, dish: 'Gravel' }, { ...recipe, sourceUrl: 'javascript:alert(1)' }])
    assert.equal((await call('POST', '/api/recipes', bad)).status, 400)
  assert.equal((await call('POST', '/api/recipes', recipe, { 'content-type': 'text/plain' })).status, 400)
  assert.deepEqual(await (await call('GET', '/api/recipes')).json(), [])
})

test('the passcode protects every page', async t => {
  const call = await start(t, { passcode: 'le:ek' })
  const as = code => ({ authorization: 'Basic ' + Buffer.from('mum:' + code).toString('base64') })
  assert.equal((await call('GET', '/')).status, 401)
  assert.equal((await call('GET', '/api/recipes', undefined, as('wrong'))).status, 401)
  assert.equal((await call('GET', '/api/me', undefined, as('le:ek'))).status, 200)
})

test('nothing works without logging in', async t => {
  const call = await start(t)
  const { id } = await (await call('POST', '/api/recipes', recipe)).json()
  for (const [method, path] of [['GET', '/api/recipes'], ['GET', `/api/recipes/${id}/image`], ['DELETE', `/api/recipes/${id}`], ['GET', '/api/shopping'], ['POST', '/api/import'], ['POST', '/api/photos'], ['POST', '/api/invites']])
    assert.equal((await call.guest(method, path, method === 'POST' ? {} : undefined)).status, 401, path)
  await call('POST', '/api/logout', {})
  assert.equal((await call('GET', '/api/recipes')).status, 401, 'an old cookie stops working after logging out')
})

test('people see their own recipes and shared ones, and change only their own', async t => {
  const ann = await start(t)
  const { code } = await (await ann('POST', '/api/invites', {})).json()
  const bo = await ann.enter('/api/signup', { name: 'Bo', password: 'test-password-2', code: code.toLowerCase() })
  const { id } = await (await ann('POST', '/api/recipes', recipe)).json()
  const seen = async who => (await (await who('GET', '/api/recipes')).json()).map(r => [r.title, r.by])
  assert.deepEqual(await seen(bo), [])
  assert.equal((await bo('GET', `/api/recipes/${id}/image`)).status, 404)
  assert.equal((await bo('POST', '/api/shopping', { recipeId: id })).status, 404)
  await ann('PUT', `/api/recipes/${id}/shared`, { shared: true })
  assert.deepEqual(await seen(bo), [['Soup', 'Ann']])
  assert.deepEqual(await seen(ann), [['Soup', '']])
  assert.equal((await bo('GET', `/api/recipes/${id}/image`)).status, 200)
  for (const [method, path, body] of [['PUT', `/api/recipes/${id}`, { ...recipe, title: 'Hacked' }], ['PUT', `/api/recipes/${id}/shared`, { shared: false }], ['DELETE', `/api/recipes/${id}`]])
    assert.equal((await bo(method, path, body)).status, 404)
  assert.equal(await (await ann('GET', `/api/recipes/${id}/image`)).text(), 'jpg')
  // Shopping lists are separate.
  await bo('POST', '/api/shopping', { recipeId: id })
  const [item] = await (await bo('GET', '/api/shopping')).json()
  assert.deepEqual(await (await ann('GET', '/api/shopping')).json(), [])
  assert.equal((await ann('PUT', `/api/shopping/${item.id}`, { done: true })).status, 404)
  await ann('DELETE', `/api/shopping/recipe/${id}`)
  assert.equal((await (await bo('GET', '/api/shopping')).json()).length, 2)
})

test('accounts need an invitation and the right password', async t => {
  const ann = await start(t)
  const join = (name, code, password = 'test-password-2') => ann.guest('POST', '/api/signup', { name, password, code })
  assert.equal((await join('Bo')).status, 400, 'no code')
  const { code } = await (await ann('POST', '/api/invites', {})).json()
  assert.equal((await join('Bo', code, 'short')).status, 400)
  assert.equal((await join('ANN', code)).status, 400, 'name taken')
  assert.equal((await join('Bo', code)).status, 201)
  assert.equal((await join('Cy', code)).status, 400, 'a code works once')
  const bo = await ann.enter('/api/login', { name: 'bo', password: 'test-password-2' })
  assert.equal((await bo('POST', '/api/invites', {})).status, 403)
  const phone = await ann.enter('/api/login', { name: 'Bo', password: 'test-password-2' })
  assert.equal((await bo('PUT', '/api/password', { current: 'wrong', password: 'test-password-3' })).status, 400)
  assert.equal((await bo('PUT', '/api/password', { current: 'test-password-2', password: 'test-password-3' })).status, 200)
  assert.equal((await bo('GET', '/api/recipes')).status, 200)
  assert.equal((await phone('GET', '/api/recipes')).status, 401, 'other devices are logged out')
  const login = password => ann.guest('POST', '/api/login', { name: 'Bo', password })
  assert.equal((await login('test-password-2')).status, 400)
  for (let i = 0; i < 9; i++) await login('wrong')
  assert.match((await (await login('test-password-3')).json()).error, /Too many/)
})

test('recipes from before there were accounts go to the first one', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cookbook-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const dbPath = join(dir, 'recipes.db')
  const old = new DatabaseSync(dbPath)
  old.exec('CREATE TABLE recipes (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL, image BLOB, created TEXT DEFAULT CURRENT_TIMESTAMP)')
  old.prepare('INSERT INTO recipes (data) VALUES (?)').run(JSON.stringify(recipe))
  old.close()
  const call = await start(t, { dbPath })
  assert.equal((await (await call('GET', '/api/recipes')).json()).length, 1)
  assert.deepEqual(await resetPassword(dbPath, 'Zoe'), { names: ['Ann'] })
  const { password } = await resetPassword(dbPath, 'ann')
  assert.equal((await call('GET', '/api/recipes')).status, 401)
  assert.equal((await call.guest('POST', '/api/login', { name: 'Ann', password })).status, 200)
})

test('import passes links, text and pictures on', async t => {
  const imp = { fromUrl: async (u, version) => ({ got: u + version }), fromText: async x => ({ got: x }), fromImages: async i => ({ got: i.length }) }
  const call = await start(t, { imp })
  const got = async body => (await (await call('POST', '/api/import', body)).json()).got
  assert.equal(await got({ url: 'https://youtu.be/x' }), 'https://youtu.be/x')
  assert.equal(await got({ url: 'https://a.com/cake ', version: 'Vegan' }), 'https://a.com/cake Vegan')
  assert.equal(await got({ text: 'Leek soup' }), 'Leek soup')
  assert.equal(await got({ images: ['a', 'b'] }), 2)
  assert.equal((await call('POST', '/api/import', {})).status, 400)
})

test('the same link is not added twice, except for another version on the page', async t => {
  for (const [a, b] of [['https://www.a.com/cake/?utm_source=x#comments', 'http://a.com/cake'], ['https://youtu.be/abc?si=1', 'https://m.youtube.com/watch?v=abc&t=5'], ['https://www.instagram.com/reel/X1/?igsh=2', 'https://instagram.com/ann/p/X1'], ['https://www.tiktok.com/@a/video/12?_r=1', 'https://tiktok.com/@b/video/12']])
    assert.equal(linkKey(a), linkKey(b))
  assert.notEqual(linkKey('https://a.com/?p=1'), linkKey('https://a.com/?p=2'))
  let read = 0, versions = []
  const cake = 'https://a.com/cake'
  const imp = { fromUrl: async (url, version, check) => { check(url === 'https://short.com/1' ? cake : url); read++; return { ...recipe, versions } } }
  const call = await start(t, { imp })
  const answer = async (path, body) => { const res = await call('POST', path, body); return [res.status, await res.json()] }
  const [, { id }] = await answer('/api/recipes', { ...recipe, title: 'Cake', sourceUrl: cake })
  for (const url of ['https://www.a.com/cake/#top', 'https://short.com/1']) {
    const [status, body] = await answer('/api/import', { url })
    assert.deepEqual([status, body], [400, { error: 'You already have this recipe: Cake.', recipe: { id, more: true } }])
  }
  assert.equal(read, 0) // refused before the AI reads anything
  assert.equal((await answer('/api/import', { url: cake, more: true }))[0], 400)
  versions = ['Thin', 'Thick']
  assert.equal((await answer('/api/import', { url: cake, more: true }))[0], 200)
  assert.equal((await answer('/api/import', { url: cake, version: 'Thick' }))[0], 200)
  const save = body => answer('/api/recipes', { ...recipe, sourceUrl: cake, ...body }).then(([status]) => status)
  assert.deepEqual([await save({ title: 'Other' }), await save({ title: 'cake', more: true }), await save({ title: 'Thick cake', more: true })], [400, 400, 201])
  assert.deepEqual([await save({ sourceUrl: '' }), await save({ sourceUrl: '' })], [201, 201]) // written by hand
  const other = await call.enter('/api/signup', { name: 'Bo', password: 'test-password-2', code: (await (await call('POST', '/api/invites', {})).json()).code })
  assert.equal((await other('POST', '/api/recipes', { ...recipe, sourceUrl: cake })).status, 201) // someone else's cookbook
})

test('ingredients are matched to the step that first uses them', () => {
  const [, code] = readFileSync(new URL('index.html', import.meta.url), 'utf8').match(/\/\/ <match>.*\n([\s\S]*?)\/\/ <\/match>/)
  const perStep = new Function(code + '; return perStep')()
  assert.deepEqual(perStep(['120 g unsalted butter', '10 g butter, for greasing', '180 g chocolate', '4 eggs (2 whole eggs and 2 egg yolks)', '40 g caster sugar', '3 tbsp flour', 'Icing sugar, for dusting'], [
    'Melt the 120 g butter and the chocolate in a bowl.', 'Grease 6 ramekins with the 10 g butter.', 'Whisk together the sugar, 2 eggs and 2 egg yolks.',
    'Fold the flour through the egg mixture.', 'Mix the melted butter, sugar and chocolate.', 'Bake for 10 minutes.', 'Dust with icing sugar.']), [
    ['120 g unsalted butter', '180 g chocolate'], ['10 g butter, for greasing'], ['4 eggs (2 whole eggs and 2 egg yolks)', '40 g caster sugar'], ['3 tbsp flour'], [], [], ['Icing sugar, for dusting']])
  assert.deepEqual(perStep(['2,5 dl melk', '3 tomatoes', 'salt and pepper', '1 onion'], ['Add the tomato, onions, salt and melk.']), [['2,5 dl melk', '3 tomatoes', 'salt and pepper', '1 onion']])
})

test('a recipe is recalculated for other amounts', () => {
  const page = readFileSync(new URL('index.html', import.meta.url), 'utf8'), part = name => page.match(new RegExp(`// <${name}>.*\\n([\\s\\S]*?)// </${name}>`))[1]
  const [scaled, scaledStep, mainAmount, portionsOf] = new Function(part('match') + part('scale') + '; return [scaled, scaledStep, mainAmount, portionsOf]')()
  for (const [text, times, result] of [
    ['650g beef', 1000 / 650, '1000g beef'], ['1 Tbsp + 1 tsp (13g) kosher salt', 2, '2 Tbsp + 2 tsp (26g) kosher salt'], ['2 1/2 tsp (8 g) pepper', 2, '5 tsp (16 g) pepper'], ['1½ tbsp honey', 1.5, '2¼ tbsp honey'],
    ['juice of ½ a lemon', 3, 'juice of 1½ lemon'], ['2,5 dl melk', 3, '7,5 dl melk'], ['1,000 g flour', 1.5, '1500 g flour'], ['1.5 kg pork', .5, '0.75 kg pork'], ['3-4 chicken wings', 2, '6-8 chicken wings'],
    ['1 (283g) bottle mustard', 2, '2 (283g) bottle mustard'], ['2 x 400 g tins tomatoes', 2, '4 x 400 g tins tomatoes'], ['2 chicken breasts (200g each)', 2, '4 chicken breasts (200g each)'], ['681g ground beef (75-80% lean), divided into 4x 171g patties', 2, '1362g ground beef (75-80% lean), divided into 8x 171g patties'],
    ['700g chuck (50/50 split, 80/20 meat to fat ratio)', 2, '1400g chuck (50/50 split, 80/20 meat to fat ratio)'], ['680 g brisket, cut into 2-3" (5-7.6 cm) chunks', .5, '340 g brisket, cut into 2-3" (5-7.6 cm) chunks'], ['250 g milk, warmed to 95°F (35°C)', 2, '500 g milk, warmed to 95°F (35°C)'],
    ['1 onion, cut into 4 pieces', 2, '2 onion, cut into 4 pieces'], ['2.5cm (1in) piece ginger', 2, '5cm (2in) piece ginger'], ['30g cornflour, dissolved in 60ml water', 2, '60g cornflour, dissolved in 120ml water'], ['450 g beef, divided into 8 balls of 57g (454g total)', 2, '900 g beef, divided into 16 balls of 57g (908g total)'], ['4 eggs (2 whole eggs and 2 egg yolks)', 1.5, '6 eggs (3 whole eggs and 3 egg yolks)'], ['Salt, to taste', 3, 'Salt, to taste'], ['475ml water (32°C/90°F)', 2, '950ml water (32°C/90°F)'], ['1 tsp 5-spice', 2, '2 tsp 5-spice']])
    assert.equal(scaled(text, times), result)
  assert.equal(scaled('1 1/2 tsp  salt', 1), '1 1/2 tsp  salt')
  assert.equal(scaledStep('Melt the butter: 75g in a 6.72 l heavy pot, add 20 g sugar, 5 minutes', ['75g butter', '100 g sugar'], 2), 'Melt the butter: 150g in a 6.72 l heavy pot, add 20 g (original amount) sugar, 5 minutes')
  assert.deepEqual([mainAmount('1 Tbsp (15g) paste').low, mainAmount('3 eggs').low, mainAmount('salt')], [15, 3, undefined])
  assert.deepEqual(['4', '4-6 people', '24 cookies', ''].map(s => Object.values(portionsOf(s))), [[4, 'portions'], [4, 'people'], [24, 'cookies'], [1, '× the recipe']])
})

test('times in a step become timers, and a title is split off', () => {
  const [, code] = readFileSync(new URL('index.html', import.meta.url), 'utf8').match(/\/\/ <steps>.*\n([\s\S]*?)\/\/ <\/steps>/)
  const [stepParts, timesIn] = new Function(code + '; return [stepParts, timesIn]')()
  assert.deepEqual(stepParts('Toast the buns: medium heat, 2 minutes'), ['Toast the buns', 'Medium heat, 2 minutes'])
  assert.deepEqual(stepParts('Stir at 12:30 until done.'), ['', 'Stir at 12:30 until done.'])
  for (const [text, seconds] of [['about 4–5 minutes', 240], ['3 1/2 hours', 12600], ['1/2 hour', 1800], ['1 hour 30 minutes', 5400], ['1 uur en 15 minuten', 4500], ['30-60 seconds', 30], ['1 more minute', 60], ['a 20-minute rest', 1200], ['1½ hours', 5400], ['2 to 3 min', 120]])
    assert.deepEqual(timesIn(text).filter(p => p.seconds).map(p => p.seconds), [seconds], text)
  for (const text of ['Heat to 180°C', '3 minced cloves', 'a second bowl', '2 sections', '12 mini buns', '0 minutes']) assert.deepEqual(timesIn(text), [text])
  assert.deepEqual(timesIn('Fry 2 minutes, rest 1 hour.'), ['Fry ', { text: '2 minutes', seconds: 120 }, ', rest ', { text: '1 hour', seconds: 3600 }, '.'])
})

test('every recipe has a time, also when it does not give one', () => {
  const [, code] = readFileSync(new URL('index.html', import.meta.url), 'utf8').match(/\/\/ <steps>.*\n([\s\S]*?)\/\/ <\/steps>/)
  const [timeOf, shortTime, speedOf, timeLines] = new Function(code + '; return [timeOf, shortTime, speedOf, timeLines]')()
  for (const [time, short, speed] of [['25 min', '25 min', 'Up to 30 min'], ['20 min prep, 25 min cook', '45 min', '30 min to 1 hour'], ['1 hr 15 min', '1h 15m', 'Over 1 hour'], ['1 hour', '1 hr', '30 min to 1 hour'], ['2 h 15 min', '2h 15m', 'Over 1 hour'], ['5 hr', '5 hr', 'Over 1 hour'], ['Overnight marinade, 25 min cook', 'Overnight', 'Over 1 hour']])
    assert.deepEqual([shortTime({ time, steps: [] }), speedOf({ time, steps: [] })], [short, speed], time)
  const steps = ['Marinate the wings: at least 1 hour', 'Fry the wings: 10 minutes', 'Serve']
  assert.deepEqual(timeOf({ time: '', steps }), { minutes: 19.5, text: 'About 20 min, plus waiting' })
  assert.deepEqual([shortTime({ time: '', steps: [] }), speedOf({ time: '', steps: [] })], ['', ''])
  assert.equal(timeOf({ time: 'Quick', steps }).text, 'Quick')
  for (const [time, lines] of [['30 min prep, 30 min cook', ['1 hr', '30 min prep, 30 min cook']], ['30 min + overnight prep, 1 hour cook', ['Overnight', '30 min + overnight prep, 1 hour cook']], ['1 hour 30 min', ['1 hour 30 min', '']], ['About 40 min', ['About 40 min', '']], ['Quick', ['Quick', '']]])
    assert.deepEqual(timeLines({ time, steps: [] }), lines)
})

test('a safety warning comes right before its step', () => {
  assert.deepEqual(withWarnings(['Boil', 'Open'], [{ step: 2, warning: 'Careful: hot' }, { step: 9, warning: 'Careful: nowhere' }, { step: 1, warning: ' ' }]), ['Boil', 'Careful: hot', 'Open'])
})

test('a recipe gets shorter steps, and losing a figure is noticed', async t => {
  assert.deepEqual(lostFigures(['Bake 10-12 minutes at 180°C, 4" (10cm) apart'], ['Bake: 180°C, 10 minutes']), ['12'])
  const call = await start(t, { imp: { shorten: async r => [r.title + ': short'] } })
  const { id } = await (await call('POST', '/api/recipes', recipe)).json(), before = await (await call('GET', '/api/backup')).json()
  assert.equal((await call('POST', `/api/recipes/${id}/shorten`, {})).status, 200)
  assert.deepEqual((await (await call('GET', '/api/recipes')).json())[0].steps, ['Soup: short'])
  assert.equal((await call('POST', '/api/recipes/99/shorten', {})).status, 404)
  // An older backup still recognises the recipe, and leaves the short steps alone.
  assert.deepEqual(await (await call('POST', '/api/restore', before)).json(), { added: 0, skipped: 1 })
  assert.deepEqual((await (await call('GET', '/api/recipes')).json())[0].steps, ['Soup: short'])
})

test('cups and other American measures become metric', () => {
  for (const [from, to] of [
    ['2 cups all-purpose flour', '250 g all-purpose flour'], ['1 1/2 cups (packed) brown sugar', '300 g (packed) brown sugar'], ['1½ cups whole milk', '360 ml whole milk'],
    ['1/4 cup of olive oil', '60 ml olive oil'], ['½ cup (115g) cold unsalted butter', '115g cold unsalted butter'], ['115 g (½ cup) butter', '115 g butter'], ['1 cup / 240 ml water', '240 ml water'],
    ['2-3 cups spinach', '60-90 g spinach'], ['1 to 2 cups chicken stock', '240-480 ml chicken stock'], ['1 cup buttermilk', '240 ml buttermilk'], ['1 cup milk chocolate chips', '170 g milk chocolate chips'],
    ['1 cup peanut butter', '250 g peanut butter'], ['Flour, 2 cups', 'Flour, 250 g'], ['1 cup + 2 tbsp flour', '125 g + 2 tbsp flour'], ['6 cups water', '1.44 l water'], ['1 cup dragon scales', '240 ml dragon scales'],
    ['1 (14-ounce) can tomatoes', '1 (400 g) can tomatoes'], ['1.5 lbs ground beef', '680 g ground beef'], ['2 sticks butter', '225 g butter'], ['4 cinnamon sticks', '4 cinnamon sticks'], ['2 celery sticks', '2 celery sticks'],
    ['Grease four 6 oz ramekins.', 'Grease four 180 ml ramekins.'], ['Bake at 350°F for 10 minutes.', 'Bake at 180°C for 10 minutes.'], ['Heat to 450°F (230°C).', 'Heat to 230°C.'], ['Heat to 230°C (450°F).', 'Heat to 230°C.'], ['Cook the chicken to 165 °F.', 'Cook the chicken to 74°C.'],
    ['1 and 3/4 cups flour', '220 g flour'], ['1-1/2 cups flour', '190 g flour'], ['1/2-3/4 cup water', '120-180 ml water'], ['Fold in 3/4 cup of the walnuts.', 'Fold in 90 g of the walnuts.'], ['1 cup room temperature butter', '225 g room temperature butter'],
    ['a 9x5 inch loaf pan', 'a 23x13 cm loaf pan'], ['an 8-inch tin', 'an 20 cm tin'], ['12mm (1/2 inch) of water', '12mm of water'], ['Roll out to 1/4 inch.', 'Roll out to 0.5 cm.'], ['a 9 inch (23 cm) pan', 'a 23 cm pan'], ['discs of 10–12cm (4–5 inches) wide', 'discs of 10–12cm wide'], ['4-5 inches wide', '10-13 cm wide'], ['4 to 5 inches', '10-13 cm'],
    ['Add 1 cup flour and 1/2 cup sugar.', 'Add 125 g flour and 100 g sugar.'], ['Fill 12 cupcake cases', 'Fill 12 cupcake cases'], ['2 tbsp sugar', '2 tbsp sugar'], ['200 g flour', '200 g flour'], ['3 eggs', '3 eggs'],
  ]) assert.equal(toMetric(from), to)
})

test('favorites belong to one person and go along in a backup', async t => {
  const call = await start(t)
  const { id } = await (await call('POST', '/api/recipes', recipe)).json()
  const liked = async who => (await (await who('GET', '/api/recipes')).json()).map(r => r.favorite)
  assert.deepEqual(await liked(call), [false])
  for (let i = 0; i < 2; i++) assert.equal((await call('PUT', `/api/recipes/${id}/favorite`, { favorite: true })).status, 200)
  assert.deepEqual(await liked(call), [true])
  const other = await call.enter('/api/signup', { name: 'Bob', password: 'test-password-2', code: (await (await call('POST', '/api/invites', {})).json()).code })
  assert.equal((await other('PUT', `/api/recipes/${id}/favorite`, { favorite: true })).status, 404)
  await call('PUT', `/api/recipes/${id}/shared`, { shared: true })
  assert.deepEqual(await liked(other), [false])
  const backup = await (await call('GET', '/api/backup')).json()
  await call('PUT', `/api/recipes/${id}`, { ...recipe, title: 'Stew' })
  assert.deepEqual(await liked(call), [true])
  await call('PUT', `/api/recipes/${id}/favorite`, { favorite: false })
  assert.deepEqual(await liked(call), [false])
  await call('POST', '/api/restore', backup)
  assert.deepEqual(await liked(call), [true])
  await other('POST', '/api/restore', backup)
  assert.deepEqual((await liked(other)).sort(), [false, true])
})

test('a backup can be put back, and twice does no harm', async t => {
  const call = await start(t)
  await call('POST', '/api/recipes', recipe)
  const backup = await (await call('GET', '/api/backup')).json()
  assert.equal(backup.recipes[0].image, recipe.image)
  const other = await call.enter('/api/signup', { name: 'Bob', password: 'test-password-2', code: (await (await call('POST', '/api/invites', {})).json()).code })
  assert.equal((await (await other('GET', '/api/backup')).json()).recipes.length, 0)
  assert.deepEqual(await (await other('POST', '/api/restore', backup)).json(), { added: 1, skipped: 0 })
  assert.deepEqual(await (await other('POST', '/api/restore', backup)).json(), { added: 0, skipped: 1 })
  assert.equal((await (await other('GET', '/api/recipes')).json())[0].title, 'Soup')
  // The same recipe with a better name and photo is renewed, and keeps the notes made here.
  const { id } = (await (await other('GET', '/api/recipes')).json())[0]
  await other('PUT', `/api/recipes/${id}`, { ...recipe, notes: 'Mine' })
  const photo = Buffer.from('new photo').toString('base64')
  assert.deepEqual(await (await other('POST', '/api/restore', { cookbook: 1, recipes: [{ ...recipe, title: 'Plain soup', dish: 'Sandwiches', notes: 'Old', image: photo }] })).json(), { added: 0, skipped: 1 })
  const [renewed] = (await (await other('GET', '/api/backup')).json()).recipes
  assert.deepEqual([renewed.title, renewed.dish, renewed.notes, renewed.image], ['Plain soup', 'Sandwiches', 'Mine', photo])
  // One bad recipe means that nothing is added.
  assert.equal((await other('POST', '/api/restore', { cookbook: 1, recipes: [{ ...recipe, title: 'New' }, { title: 'Bad' }] })).status, 400)
  assert.equal((await (await other('GET', '/api/recipes')).json()).length, 1)
  assert.equal((await call.guest('GET', '/api/backup')).status, 401)
  assert.equal((await call('PUT', '/api/key', { key: 'sk-ant-x' })).status, 404)
})

test('on the phone there is no login, but other apps are kept out', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'phone-')), before = process.env.ANTHROPIC_API_KEY
  t.after(() => { rmSync(dir, { recursive: true }); if (before === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = before })
  const call = await start(t, { dbPath: join(dir, 'r.db'), phone: true, passcode: 'secret' })
  assert.equal((await call('GET', '/api/recipes')).status, 401)
  const headers = { 'content-type': 'application/json', authorization: 'Basic ' + btoa('cookbook:secret') }
  assert.equal((await call('POST', '/api/recipes', recipe, headers)).status, 201)
  assert.equal((await call('PUT', '/api/key', { key: 'nonsense' }, headers)).status, 400)
  assert.equal((await call('PUT', '/api/key', { key: ' sk-ant-test_1 ' }, headers)).status, 200)
  assert.equal(readFileSync(join(dir, 'ai-key'), 'utf8'), 'sk-ant-test_1')
  const me = await (await call('GET', '/api/me', undefined, headers)).json()
  assert.deepEqual(me.user, { name: 'You', owner: true, phone: true, profile: false, needsCode: false, mac: false, share: { on: false, busy: false, last: 0, error: '' }, key: true, version: '' })
})

test('the phone takes only newer, signed updates that start', async t => {
  const home = mkdtempSync(join(tmpdir(), 'home-')), { privateKey, publicKey } = generateKeyPairSync('ed25519')
  t.after(() => rmSync(home, { recursive: true, force: true }))
  cpSync(join(import.meta.dirname, 'phone/phone.js'), join(home, 'phone.js'))
  writeFileSync(join(home, 'package.json'), '{"type":"module"}')
  writeFileSync(join(home, 'version.txt'), '20260101000000')
  writeFileSync(join(home, 'update.pub'), publicKey.export({ type: 'spki', format: 'pem' }))
  symlinkSync(join(import.meta.dirname, 'node_modules'), join(home, 'node_modules'))
  const files = Object.fromEntries(['server.js', 'importer.js', 'metric.js', 'sync.js', 'people.js', 'index.html'].map(f => [f, readFileSync(join(import.meta.dirname, f), 'base64')]))
  const pack = (version, files) => { const content = JSON.stringify({ version, files }); return { content, signature: sign(null, Buffer.from(content), privateKey).toString('base64') } }
  let offer
  const github = createServer((req, res) => res.end(JSON.stringify(offer))).listen(0, '127.0.0.1')
  await once(github, 'listening')
  t.after(() => github.close())
  const get = o => { offer = o; return update(home, `http://127.0.0.1:${github.address().port}/`) }
  const current = () => existsSync(join(home, 'updates/current')) && readFileSync(join(home, 'updates/current'), 'utf8')

  assert.equal(await get(pack('20250101000000', files)), '')
  const good = pack('20260202000000', files)
  await assert.rejects(get({ ...good, content: good.content.replace('20260202', '20270202') }), /not signed/)
  await assert.rejects(get(pack('20260202000000', { '../phone.js': '' })), /not valid/)
  await assert.rejects(get(pack('20260202000000', { ...files, 'server.js': Buffer.from('broken(').toString('base64') })), /does not start/)
  assert.equal(current(), false)
  assert.equal(await get(good), '20260202000000')
  assert.equal(current(), '20260202000000')
  assert.equal(await get(good), '')
})

// A pretend GitHub with the three answers the sharing uses.
async function storage(t) {
  const files = new Map(), blobs = new Map(), hub = { files, status: 0, stale: null, puts: 0 }
  const server = createServer(async (req, res) => {
    const json = (value, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
    if (hub.status || req.headers.authorization !== 'Bearer k') return json({}, hub.status || 401)
    if (req.url.startsWith('/git/trees/main')) return json({ tree: [{ path: 'README.md', sha: 'x' }, ...hub.stale ?? [...files].map(([path, sha]) => ({ path, sha }))] })
    if (req.url.startsWith('/git/blobs/')) return res.end(blobs.get(req.url.slice(11)))
    const path = req.url.replace('/contents/', ''), body = JSON.parse(Buffer.concat(await req.toArray()))
    if (body.sha !== files.get(path)) return json({}, files.has(path) && !body.sha ? 422 : 409)
    const content = Buffer.from(body.content, 'base64'), sha = createHash('sha1').update(content).digest('hex')
    files.set(path, sha); blobs.set(sha, content); hub.puts++
    json({ content: { sha } }, 201)
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  hub.add = (uid, recipe) => { const text = JSON.stringify(recipe), sha = createHash('sha1').update(text).digest('hex'); files.set(`recipes/${uid}.json`, sha); blobs.set(sha, text) }
  hub.url = `http://127.0.0.1:${server.address().port}`
  hub.device = () => {
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE recipes (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT, image BLOB, userId INTEGER)')
    const sync = createSync({ db, userId: 1, check: checkRecipe, key: () => 'k', store: `http://127.0.0.1:${server.address().port}` })
    const { image, ...rest } = recipe
    return { db, sync: async () => { await sync.run(); assert.equal(sync.state().error, '') }, run: sync.run, state: sync.state,
      add: (title, more) => db.prepare('INSERT INTO recipes (data, image, userId) VALUES (?, ?, 1)').run(JSON.stringify({ ...rest, title, sourceUrl: `https://a.com/${title}`, ...more }), Buffer.from('jpg')),
      set: (title, field, value) => db.prepare(`UPDATE recipes SET data = json_set(data, '$.${field}', ?) WHERE data ->> 'title' = ?`).run(value, title),
      remove: title => db.prepare("DELETE FROM recipes WHERE data ->> 'title' = ?").run(title),
      get: field => db.prepare('SELECT data, image FROM recipes').all().map(r => JSON.parse(r.data)[field ?? 'title']).sort() }
  }
  return hub
}

test('recipes added, changed or deleted in one app arrive in the others', async t => {
  const hub = await storage(t), mac = hub.device(), mum = hub.device()
  mac.add('Soup'); mac.add('Pie'); mum.add('Stew')
  await mac.sync(); await mum.sync(); await mac.sync()
  assert.deepEqual([mac.get(), mum.get()], [['Pie', 'Soup', 'Stew'], ['Pie', 'Soup', 'Stew']])
  assert.equal(Buffer.from(mum.db.prepare("SELECT image FROM recipes WHERE data ->> 'title' = 'Pie'").get().image).toString(), 'jpg')
  mum.set('Pie', 'title', 'Apple pie'); mac.remove('Stew')
  await mum.sync(); await mac.sync(); await mum.sync()
  assert.deepEqual([mac.get(), mum.get()], [['Apple pie', 'Soup'], ['Apple pie', 'Soup']])
  // When nothing changed, nothing is sent. Undoing a change on the other side arrives too.
  const { puts } = hub
  await mac.sync(); await mum.sync()
  assert.equal(hub.puts, puts)
  mac.set('Apple pie', 'title', 'Pie'); await mac.sync(); await mum.sync()
  assert.deepEqual(mum.get(), ['Pie', 'Soup'])
})

test('sharing never loses a recipe', async t => {
  const hub = await storage(t), mac = hub.device(), mum = hub.device()
  // The same recipe that was already on both is not doubled, and notes made on one stay.
  mac.add('Soup'); mum.add('Leek soup', { sourceUrl: 'https://a.com/Soup', notes: 'Less salt' })
  await mac.sync(); await mum.sync(); await mac.sync()
  assert.deepEqual([mac.get(), mum.get(), mac.get('notes')], [['Soup'], ['Soup'], ['Less salt']])
  // Changed in both: both versions stay.
  mac.set('Soup', 'title', 'Mac soup'); mum.set('Soup', 'title', 'Mum soup')
  await mac.sync(); await mum.sync(); await mac.sync()
  assert.deepEqual([mac.get(), mum.get()], [['Mac soup', 'Mum soup'], ['Mac soup', 'Mum soup']])
  // Deleted in one while changed in the other: the change wins.
  mac.remove('Mac soup'); mum.set('Mac soup', 'time', '1 hour')
  await mac.sync(); await mum.sync(); await mac.sync()
  assert.deepEqual([mac.get(), mum.get()], [['Mac soup', 'Mum soup'], ['Mac soup', 'Mum soup']])
  // An old answer from GitHub does not undo a newer change.
  const old = [...hub.files].map(([path, sha]) => ({ path, sha }))
  mac.set('Mac soup', 'title', 'New soup'); await mac.sync()
  hub.stale = old; await mac.sync(); hub.stale = null
  assert.deepEqual(mac.get(), ['Mum soup', 'New soup'])
  // An emptied storage is filled again, and a broken file in it does no harm.
  hub.files.clear(); hub.add('bad', { title: 'No fields' }); hub.add('bad2', { ...recipe, sourceUrl: 'javascript:alert(1)' })
  await mac.sync()
  assert.deepEqual([mac.get(), hub.files.size], [['Mum soup', 'New soup'], 4])
  // Without a connection or with a wrong key everything stays, and it says why.
  for (const [status, words] of [[401, /wrong/], [403, /not change/], [404, /does not open/], [500, /problem/]]) {
    hub.status = status; await mac.run(); assert.match(mac.state().error, words)
  }
  assert.equal(mac.get().length, 2)
})

test('a code opens one box, and a wrong one opens none', async () => {
  const code = newCode(), salt = 'c2FsdA==', boxes = [await lock({ name: 'Ann' }, newCode(), salt), await lock({ name: 'Annabella' }, code, salt)]
  assert.match(code, /^\d{3}( \d{3}){4}$/)
  assert.equal((await unlock({ salt, boxes }, ` ${code.replaceAll(' ', '-')}`)).name, 'Annabella')
  assert.equal(await unlock({ salt, boxes }, newCode()), null)
  assert.equal(await unlock({ salt, boxes }, ''), null)
  assert.ok(!boxes.some(b => Buffer.from(b, 'base64').includes('Annabella')))
})

test('everyone has their own recipes, sees those of the others in the community, and can send one', async t => {
  const hub = await storage(t), dirs = [], before = process.env.ANTHROPIC_API_KEY
  t.after(() => { for (const d of dirs) rmSync(d, { recursive: true }); if (before === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = before })
  const codes = { max: newCode(), mum: newCode(), sis: newCode() }, salt = 'c2FsdA=='
  const boxes = await Promise.all(Object.entries(codes).map(([who, code], i) => lock({ id: i ? who : 'recipes', name: who, key: 'k', ai: 'sk-ant-family', owner: 'max', names: { recipes: 'max', mum: 'mum', sis: 'sis' } }, code, salt)))
  const list = createServer((req, res) => res.end(JSON.stringify({ salt, boxes }))).listen(0, '127.0.0.1')
  await once(list, 'listening')
  t.after(() => list.close())
  const { image, ...rest } = recipe
  hub.add('soup-1', { ...rest, title: 'Soup', image }); hub.add('gone-1', { deleted: true })
  const device = async (dir = mkdtempSync(join(tmpdir(), 'person-'))) => {
    dirs.includes(dir) || dirs.push(dir)
    const call = await start(t, { dbPath: join(dir, 'r.db'), phone: true, empty: true, store: hub.url, people: `http://127.0.0.1:${list.address().port}` })
    const ok = async (...args) => { const res = await call(...args), data = await res.json(); assert.ok(res.ok, data.error); return data }
    return { dir, call, ok, me: async () => (await ok('GET', '/api/me')).user, sync: () => ok('POST', '/api/sync', {}), titles: async () => (await ok('GET', '/api/recipes')).map(r => r.title).sort() }
  }
  const max = await device(), mum = await device(), sis = await device()
  assert.equal((await max.me()).needsCode, true)
  assert.equal((await max.call('POST', '/api/profile', { code: newCode() })).status, 400)
  for (const [who, d] of Object.entries({ max, mum, sis })) await d.ok('POST', '/api/profile', { code: codes[who] })
  // The first person has recipes already, the others start empty and find those in the community.
  await max.sync()
  await mum.sync()
  assert.deepEqual([(await mum.me()).name, await max.titles(), await mum.titles()], ['mum', ['Soup'], []])
  const community = async (d, now = '') => { const { recipes, error } = await d.ok('GET', `/api/community${now}`); assert.equal(error, ''); return recipes.map(r => `${r.title} by ${r.by}`) }
  assert.deepEqual([await community(mum, '?now'), await community(mum), await community(mum, '?now'), await community(max)], [[], ['Soup by max'], ['Soup by max'], []])
  assert.equal(await (await mum.call('GET', '/api/community/image?from=recipes&recipe=soup-1')).text(), 'jpg')
  assert.equal((await mum.call('GET', '/api/community/image?from=recipes&recipe=gone-1')).status, 404)
  // A copy of a recipe leaves the community, and is not shown twice to someone else.
  await mum.ok('POST', '/api/shared?from=recipes&recipe=soup-1', {}); await mum.sync()
  assert.deepEqual([await mum.titles(), await community(mum), await community(sis), await community(max)], [['Soup'], [], ['Soup by max'], []])
  // A copy is really someone's own: deleting it leaves the other one alone.
  await mum.ok('DELETE', `/api/recipes/${(await mum.ok('GET', '/api/recipes'))[0].id}`); await mum.sync(); await max.sync()
  assert.deepEqual([await mum.titles(), await max.titles()], [[], ['Soup']])
  // Sending: mum adds a recipe, and her link gives sister a copy, only once.
  const { id } = await mum.ok('POST', '/api/recipes', { ...recipe, title: 'Pie', ingredients: ['1 apple'] })
  const { url } = await mum.ok('GET', `/api/recipes/${id}/link`), [from, uid] = new URL(url).hash.slice(1).split('/'), path = `/api/shared?from=${from}&recipe=${uid}`
  assert.equal(from, 'mum')
  assert.deepEqual([await community(max), await community(sis)], [['Pie by mum'], ['Soup by max', 'Pie by mum']])
  assert.equal((await sis.ok('GET', path)).title, 'Pie')
  assert.deepEqual(await sis.titles(), [])
  assert.deepEqual(await sis.ok('POST', path, {}), await sis.ok('POST', path, {}))
  assert.deepEqual([await sis.titles(), await max.titles()], [['Pie'], ['Soup']])
  assert.equal((await sis.call('GET', '/api/shared?from=../recipes&recipe=soup-1')).status, 400)
  assert.equal((await sis.call('GET', '/api/shared?from=max&recipe=nothing')).status, 400)
  // The same code on a new device brings everything back. Someone else's code on a used one is refused.
  await sis.sync()
  const again = await device()
  await again.ok('POST', '/api/profile', { code: codes.sis }); await again.sync()
  assert.deepEqual(await again.titles(), ['Pie'])
  assert.equal((await again.call('POST', '/api/profile', { code: codes.mum })).status, 400)
  assert.equal((await (await device(again.dir)).me()).name, 'sis')
  // Logging out empties the device for the next person, also after a restart. Whoever comes back finds everything, also what is not online.
  const pie = (await again.ok('GET', '/api/recipes'))[0].id
  await again.ok('PUT', `/api/recipes/${pie}/favorite`, { favorite: true }); await again.ok('POST', '/api/shopping', { recipeId: pie })
  hub.status = 500
  await again.ok('POST', '/api/recipes', { ...recipe, title: 'Offline', ingredients: ['1 egg'] })
  await again.ok('POST', '/api/logout', {})
  hub.status = 0
  assert.equal((await again.me()).needsCode, true)
  assert.equal((await again.call('GET', '/api/recipes')).status, 401)
  const back = await device(again.dir)
  assert.equal((await back.me()).needsCode, true)
  await back.ok('POST', '/api/profile', { code: codes.max }); await back.sync()
  assert.deepEqual([await back.titles(), await back.ok('GET', '/api/shopping')], [['Soup'], []])
  await back.ok('POST', '/api/logout', {})
  await back.ok('POST', '/api/profile', { code: codes.sis })
  assert.deepEqual([await back.titles(), (await back.ok('GET', '/api/shopping')).length, (await back.ok('GET', '/api/recipes')).find(r => r.title === 'Pie').favorite], [['Offline', 'Pie'], 1, true])
  await back.sync(); await sis.sync(); await max.sync()
  assert.deepEqual([await sis.titles(), await max.titles()], [['Offline', 'Pie'], ['Soup']])
})

test('an app with a broken login file still opens', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'broken-'))
  t.after(() => rmSync(dir, { recursive: true }))
  writeFileSync(join(dir, 'profile.json'), '')
  const call = await start(t, { dbPath: join(dir, 'r.db'), phone: true, empty: true })
  assert.equal((await (await call('GET', '/api/me')).json()).user.needsCode, true)
})

test('the button switches a running app to a newer version', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'renew-')), dbPath = join(dir, 'r.db'), used = []
  t.after(() => rmSync(dir, { recursive: true }))
  let version = ''
  const app = createApp({ dbPath, phone: true, updates: { find: async () => version, use: v => used.push(v) } }).listen(0, '127.0.0.1')
  await once(app, 'listening')
  const { port } = app.address(), post = (path, body) => fetch(`http://127.0.0.1:${port}/api/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json())
  await post('recipes', recipe)
  assert.deepEqual([await post('update', {}), used], [{ version: '' }, []])
  version = '20270101000000'
  assert.deepEqual([await post('update', {}), used], [{ version }, [version]])
  // The next one gets the same port and recipes.
  await app.stop()
  const next = createApp({ dbPath, phone: true }).listen(port, '127.0.0.1')
  await once(next, 'listening')
  t.after(() => next.close())
  const recipes = () => fetch(`http://127.0.0.1:${port}/api/recipes`)
  assert.equal((await (await recipes().catch(recipes)).json()).length, 1) // the first try may meet the closed connection
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/update`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 404)
})

test('the scripts in the page can be read', () => {
  const scripts = [...readFileSync(join(import.meta.dirname, 'index.html'), 'utf8').matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
  assert.equal(scripts.length, 3)
  for (const [, code] of scripts) assert.equal(spawnSync(process.execPath, ['--check', '--input-type=module', '-'], { input: code, encoding: 'utf8' }).stderr, '')
})
