#!/bin/bash
# Puts "My Cookbook.app" in Applications: the cookbook in its own window on this Mac. Needs node, ffmpeg and yt-dlp on the Mac, see the README.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="$(mktemp -d)"; trap 'rm -rf "$OUT"' EXIT
APP="$OUT/My Cookbook.app"; IN="$APP/Contents/Resources"
mkdir -p "$APP/Contents/MacOS" "$IN/app" "$OUT/icon.iconset"
swiftc -O -swift-version 5 mac/Main.swift -o "$APP/Contents/MacOS/My Cookbook"
for s in 16 32 128 256; do sips -z $s $s icon.png --out "$OUT/icon.iconset/icon_${s}x$s.png" >/dev/null; sips -z $((s*2)) $((s*2)) icon.png --out "$OUT/icon.iconset/icon_${s}x$s@2x.png" >/dev/null; done
iconutil -c icns "$OUT/icon.iconset" -o "$IN/icon.icns"
cp server.js importer.js metric.js sync.js people.js index.html title.ttf icon.png manifest.json package.json phone/phone.js phone/update.pub "$IN/app"
date -u +%Y%m%d%H%M%S > "$IN/app/version.txt"
rsync -a --exclude '*.ts' --exclude '*.mts' --exclude '*.cts' --exclude '*.map' --exclude src --exclude .bin node_modules "$IN/app"
[ ! -f models/ggml-small.bin ] || cp -c models/ggml-small.bin "$IN"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>My Cookbook</string>
<key>CFBundleExecutable</key><string>My Cookbook</string>
<key>CFBundleIdentifier</key><string>home.cookbook.mac</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIconFile</key><string>icon</string>
<key>CFBundleShortVersionString</key><string>$(date +%Y.%m.%d)</string>
<key>CFBundleURLTypes</key><array><dict><key>CFBundleURLName</key><string>home.cookbook</string><key>CFBundleURLSchemes</key><array><string>mycookbook</string></array></dict></array>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
codesign --force --sign - "$APP"
rm -rf "/Applications/My Cookbook.app"
mv "$APP" /Applications
echo "Installed My Cookbook in Applications"
