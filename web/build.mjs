// Makes docs/app: the cookbook for iPhones, which GitHub shows at https://meestermaxie.github.io/my-cookbook/app/
// The first time: npm ci in this folder. For testing: WEB_STORE, WEB_PEOPLE and OUT point it to a pretend storage.
import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const here = import.meta.dirname, root = join(here, '..'), out = process.env.OUT || join(root, 'docs/app')
mkdirSync(out, { recursive: true })
const text = value => value ? JSON.stringify(value) : 'undefined'
const options = { outdir: out, bundle: true, format: 'esm', target: 'safari16.4', minify: true, legalComments: 'none', logLevel: 'warning' }
await build({ ...options, entryPoints: [join(here, 'page.js')] })
await build({ ...options, entryPoints: [join(here, 'worker.js')], inject: [join(here, 'node.js')],
  define: { WEB_STORE: text(process.env.WEB_STORE), WEB_PEOPLE: text(process.env.WEB_PEOPLE) },
  plugins: [{ name: 'node', setup(b) { b.onResolve({ filter: /^node:/ }, () => ({ path: join(here, 'node.js') })) } }],
})
copyFileSync(join(here, 'node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm'), join(out, 'sqlite3.wasm'))
for (const f of ['icon.png', 'title.ttf']) copyFileSync(join(root, f), join(out, f))
writeFileSync(join(out, 'manifest.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(root, 'manifest.json'))), start_url: './', scope: './', icons: [{ src: 'icon.png', sizes: '512x512', type: 'image/png' }] }))

let html = readFileSync(join(root, 'index.html'), 'utf8')
for (const [from, to] of [
  ['<meta charset="utf-8">', `<meta charset="utf-8">\n<meta name="robots" content="noindex">\n<meta http-equiv="content-security-policy" content="default-src 'self' 'unsafe-inline'; img-src 'self' data: blob:">`],
  ['<script type="module">', `<script type="module">\nawait import('./page.js')`],
  ['"/manifest.json"', '"manifest.json"'],
]) { if (html.split(from).length !== 2) throw new Error(`index.html should have this once: ${from}`); html = html.replace(from, () => to) }
writeFileSync(join(out, 'index.html'), html.replace(/(["'])\/(icon\.png|title\.ttf)/g, '$1$2'))

const version = createHash('sha256')
for (const f of ['index.html', 'page.js', 'worker.js', 'sqlite3.wasm', 'title.ttf', 'icon.png', 'manifest.json']) version.update(readFileSync(join(out, f)))
writeFileSync(join(out, 'sw.js'), readFileSync(join(here, 'sw.js'), 'utf8').replaceAll('WEB_VERSION', JSON.stringify(version.update(readFileSync(join(here, 'sw.js'))).digest('hex').slice(0, 12))))
