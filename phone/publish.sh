#!/bin/bash
# Sends the cookbook to the phones: phone/publish.sh "What changed"
# Changes to src/, res/, parts/ or the packages in node_modules need a new APK from build.sh instead.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -n "${1:-}" ] || { echo 'Say what changed: phone/publish.sh "What changed"'; exit 1; }
npm test
node --input-type=module -e "
import { sign, createPrivateKey } from 'node:crypto'; import { readFileSync, writeFileSync } from 'node:fs'
const files = Object.fromEntries(['server.js', 'importer.js', 'metric.js', 'sync.js', 'people.js', 'index.html', 'title.ttf', 'icon.png', 'manifest.json'].map(f => [f, readFileSync(f, 'base64')]))
const content = JSON.stringify({ version: new Date().toISOString().replace(/\D/g, '').slice(0, 14), files })
writeFileSync('phone/update.json', JSON.stringify({ content, signature: sign(null, Buffer.from(content), createPrivateKey(readFileSync('android/update.key'))).toString('base64') }))"
[ -d web/node_modules ] || (cd web && npm ci --ignore-scripts)
node web/build.mjs # the iPhone version, in docs/app
git add -A
git commit -q -m "$1" -m "Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>"
git push -q
echo "Published. Phones pick it up within about an hour of use."
