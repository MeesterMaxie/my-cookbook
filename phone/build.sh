#!/bin/bash
# Builds "../My Cookbook.apk": the cookbook itself, running on the phone. Works like ../android/build.sh and is signed with the same key.
# parts/ holds node, python and yt-dlp for Android, from packages.termux.dev.
set -euo pipefail
cd "$(dirname "$0")"
APP="${APP:-..}"; KEYS="${KEYS:-../android}"
SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
TOOLS="$SDK/build-tools/34.0.0"; JAR="$SDK/platforms/android-34/android.jar"
OUT="$(mktemp -d)"; trap 'rm -rf "$OUT"' EXIT
mkdir -p "$OUT/res/drawable-nodpi" "$OUT/classes" "$OUT/dex" "$OUT/apk/assets" "$OUT/apk/lib/arm64-v8a" "$OUT/app"
cp "$APP/icon.png" "$OUT/res/drawable-nodpi/icon.png"
cp "$APP"/{server.js,importer.js,metric.js,sync.js,people.js,index.html,title.ttf,icon.png,manifest.json,package.json} phone.js update.pub "$OUT/app"
date -u +%Y%m%d%H%M%S > "$OUT/app/version.txt"
rsync -a --exclude '*.ts' --exclude '*.mts' --exclude '*.cts' --exclude '*.map' --exclude src --exclude .bin --exclude @babel --exclude json-schema-to-ts --exclude ts-algebra "$APP/node_modules" "$OUT/app"
cp parts/tools.zip "$OUT/apk/assets/cookbook.zip"
(cd "$OUT/app" && zip -q -r -X ../apk/assets/cookbook.zip .)
cp parts/bin/*.so "$OUT/apk/lib/arm64-v8a"
"$TOOLS/aapt2" compile --dir res -o "$OUT/a.zip"
"$TOOLS/aapt2" compile --dir "$OUT/res" -o "$OUT/b.zip"
"$TOOLS/aapt2" link -I "$JAR" --manifest AndroidManifest.xml --min-sdk-version 27 --target-sdk-version 34 --version-code "$(date +%y%m%d%H)" --version-name "$(date +%Y.%m.%d)" --java "$OUT/gen" -o "$OUT/base.apk" "$OUT/a.zip" "$OUT/b.zip"
find src "$OUT/gen" -name '*.java' -print0 | xargs -0 javac -Xlint:all,-options,-deprecation -encoding UTF-8 -source 8 -target 8 -bootclasspath "$JAR:$TOOLS/core-lambda-stubs.jar" -d "$OUT/classes"
(cd "$OUT/classes" && jar cf ../classes.jar .)
"$TOOLS/d8" --release --min-api 27 --lib "$JAR" --output "$OUT/dex" "$OUT/classes.jar"
(cd "$OUT/dex" && zip -q ../base.apk classes.dex)
(cd "$OUT/apk" && zip -q -r -n .zip ../base.apk assets lib)
"$TOOLS/zipalign" -f 4 "$OUT/base.apk" "$OUT/aligned.apk"
"$TOOLS/apksigner" sign --ks "$KEYS/cookbook.keystore" --ks-pass "file:$KEYS/keystore.pass" --out "$OUT/signed.apk" "$OUT/aligned.apk"
"$TOOLS/apksigner" verify "$OUT/signed.apk"
mv "$OUT/signed.apk" "$APP/My Cookbook.apk"
echo "Built My Cookbook.apk"
