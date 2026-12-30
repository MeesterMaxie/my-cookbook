# Recipes

A private recipe collection. Paste a link to a recipe website or a TikTok, Instagram or YouTube video and Claude turns it into a recipe you check and save.

## Start

1. Copy `.env.example` to `.env`. Add a Claude API key from https://platform.claude.com.
2. Run `npm install` once, then `npm start`.
3. Open http://localhost:4321.

For family on the same Wi-Fi, set `PASSCODE` in `.env` and restart. The app prints the address to open on a phone. Any user name works with the passcode. On Android, install `Cookbook.apk` and fill in that address and the passcode (`android/build.sh` builds it again; keep `android/cookbook.keystore`, `keystore.pass` and `update.key`, updates need them; they are not on GitHub). On an iPhone, use Share > Add to Home Screen; on a Mac, use File > Add to Dock in Safari. Do not open this port to the internet: the connection is not encrypted.

## On the phone alone

`My Cookbook.apk` is the whole cookbook inside an Android app (Android 8.1 or newer, 64-bit). It needs no Mac: recipes stay on that phone, and the AI key is filled in under Settings. `phone/build.sh` builds it from the same files as the Mac version. `phone/parts` holds node, python and `yt-dlp` for Android from https://packages.termux.dev. If video links stop working, it needs a newer `yt-dlp` there and a new build. It does not listen to speech in videos.

`web/` makes the iPhone version: the same `server.js` and `index.html`, running inside the browser, at https://meestermaxie.github.io/my-cookbook/app/. Open that in Safari, tap Share > Add to Home Screen, and log in there. It cannot read links or videos. `phone/publish.sh` renews it together with the other apps.

### Updates

`phone/publish.sh "What changed"` tests the cookbook, signs it with `android/update.key` and sends it to GitHub as `phone/update.json`. The app looks there when it starts and every hour, checks the signature, tries the new version out next to the running one, and uses it the next time it is opened after being away for five minutes. Changes to `phone/src`, `phone/res`, `phone/parts` or the packages need a new APK.

Move recipes with Settings > Save a backup, then Put a backup back on the phone.

## On the Mac as an app

`mac/build.sh` puts My Cookbook in Applications: the same cookbook in its own window, for one person and without a Terminal. It uses node, `ffmpeg` and `yt-dlp` from this Mac (see Needs). Recipes are in `~/Library/Application Support/My Cookbook/data`, apart from those of `npm start`. It takes the same updates as the phone. Changes to `mac/` or the packages need a new build.

## People

Everyone has a personal code. `npm run person -- Name` on the Mac makes one, or shows it again; start with your own name, because the first person gets the recipes that are already in the storage. In the app the code is the password on the Log in screen; the username there does nothing. Logging out keeps that person's recipes, favorites and shopping list in a file of their own on the device (`person-….db`) until they log in again. Someone new starts empty. The Community page shows every recipe that others have and you don't, with who it is from; the names come from the locked boxes, so run `npm run person` once after adding someone.

Recipes are kept in the private repository `my-cookbook-recipes` (`sync.js`): a folder per person, with one file per recipe and its photo. Everyone with a code uses the same key to it, so in principle they could read each other's folder. The key is a fine-grained GitHub token for only that repository, with Contents: Read and write, filled in under Settings in the Mac app. It is in the public `phone/people.json` together with the AI key, locked with each code (`people.js`). After changing a key, run `npm run person` and the apps pick it up. The codes are in `data/people.json` and `data/Codes.txt`, which are not on GitHub. Removing someone takes a new key, because their app has the old one.

Share on a recipe gives a link to `docs/index.html` on GitHub Pages. That page only opens the app, which copies the recipe from the sender's folder. `npm start` does none of this.

A recipe changed in two places at once is kept twice. Only a file marked as deleted removes a recipe from the apps, never a missing file. Older versions of a recipe are in the history on GitHub. Cancel a key at https://github.com/settings/personal-access-tokens.

## Accounts

The first person to open the app makes the first account, which also gets every recipe saved before. That account can invite others: person icon > Make an invitation code. Recipes and shopping lists are private; a shared recipe can be seen, but not changed, by everyone with an account.

Forgotten password: run `npm run reset-password -- Name` on the Mac.

## Needs

- Node 24, `ffmpeg` and a current `yt-dlp`. If links stop working, update `yt-dlp` first: `/opt/homebrew/bin/python3.14 -m pip install -U --break-system-packages "yt-dlp[default]"`
- Optional, to understand speech: `whisper-cli` and the model `ggml-small.bin` in `models/`, from https://huggingface.co/ggerganov/whisper.cpp

## Backup

Settings > Save a backup puts your recipes and photos in one file, without the shopping list. On the Mac, everything is also in `data/recipes.db`. Copy that file while the app is stopped.

## Test

`npm test`
