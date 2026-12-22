#!/bin/bash
# Builds ../Cookbook.apk with the Android command line tools, without Gradle.
# Keep cookbook.keystore and keystore.pass: without them an update cannot replace the installed app.
set -euo pipefail
cd "$(dirname "$0")"
SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
TOOLS="$SDK/build-tools/34.0.0"; JAR="$SDK/platforms/android-34/android.jar"
OUT="$(mktemp -d)"; trap 'rm -rf "$OUT"' EXIT
mkdir -p "$OUT/res/drawable-nodpi" "$OUT/classes" "$OUT/dex"
cp ../icon.png "$OUT/res/drawable-nodpi/icon.png"
if [ ! -f cookbook.keystore ]; then
  (umask 077; openssl rand -hex 24 > keystore.pass)
  keytool -genkeypair -keystore cookbook.keystore -storepass:file keystore.pass -alias cookbook -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Cookbook"
  chmod 600 cookbook.keystore
fi
"$TOOLS/aapt2" compile --dir res -o "$OUT/a.zip"
"$TOOLS/aapt2" compile --dir "$OUT/res" -o "$OUT/b.zip"
# The version is the date and hour, so a newer build always counts as an update.
"$TOOLS/aapt2" link -I "$JAR" --manifest AndroidManifest.xml --min-sdk-version 26 --target-sdk-version 34 --version-code "$(date +%y%m%d%H)" --version-name "$(date +%Y.%m.%d)" --java "$OUT/gen" -o "$OUT/base.apk" "$OUT/a.zip" "$OUT/b.zip"
find src "$OUT/gen" -name '*.java' -print0 | xargs -0 javac -Xlint:all,-options,-deprecation -encoding UTF-8 -source 8 -target 8 -bootclasspath "$JAR:$TOOLS/core-lambda-stubs.jar" -d "$OUT/classes"
(cd "$OUT/classes" && jar cf ../classes.jar .)
"$TOOLS/d8" --release --min-api 26 --lib "$JAR" --output "$OUT/dex" "$OUT/classes.jar"
(cd "$OUT/dex" && zip -q ../base.apk classes.dex)
"$TOOLS/zipalign" -f 4 "$OUT/base.apk" "$OUT/aligned.apk"
"$TOOLS/apksigner" sign --ks cookbook.keystore --ks-pass file:keystore.pass --out "$OUT/Cookbook.apk" "$OUT/aligned.apk"
"$TOOLS/apksigner" verify "$OUT/Cookbook.apk"
mv "$OUT/Cookbook.apk" ../Cookbook.apk
echo "Built Cookbook.apk"
