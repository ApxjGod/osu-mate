# osu!mate

osu!mate is a Windows desktop app for managing an osu! library, reviewing plays, practicing skills, browsing beatmaps and skins, and tracking play sessions. It reads osu!lazer and osu!stable data locally. Its own collections, settings, and play history remain on this PC.

## Sign in with osu!

The app opens osu!'s sign-in page. osu!mate's Cloudflare Worker keeps the OAuth client secret and exchanges the authorization code; the desktop build contains no client secret. osu! profile and score requests go directly to osu!. The app stores its tokens encrypted for the current Windows user.

For deployment, see [oauth-worker/README.md](oauth-worker/README.md). Set the osu! OAuth callback to the deployed Worker URL plus `/oauth/callback`, then add its base URL as the GitHub Actions variable `OSU_MATE_OAUTH_API_URL`. Users then choose **Log in with osu!** and approve osu!mate in the browser.

If the OAuth secret has been pasted or published, reset it in osu! account settings before deploying the Worker.

## Online sources

Beatmap search and downloads use public community mirrors. Skin browsing uses osuskins.org's public catalog and links to creator download pages. PP Maps reads the public osu! PP Calculator catalog. Updates come from signed GitHub releases. Scores and collections are stored locally; osu!mate does not offer cloud sync.

## Build on Windows

Requirements: Windows 10/11 x64, Node.js 22+, Rust stable with the MSVC target, Visual Studio C++ Build Tools and Windows SDK, and the .NET 8 SDK. WebView2 is needed to run the app.

```powershell
npm ci
npm run sidecar
$env:OSU_MATE_OAUTH_API_URL = "https://your-osu-mate-oauth-worker.workers.dev"
npm run tauri -- build
```

The installer is written under `src-tauri/target/release/bundle/nsis/`.

## In-app updates

The Settings update check reads the latest signed release from this repository. Releases are built by `.github/workflows/release.yml` when a `v*` tag is pushed.

Before publishing, add the GitHub Actions repository secret `TAURI_SIGNING_PRIVATE_KEY`. Keep the matching private key backed up and out of the repository; the public verification key is in `src-tauri/tauri.conf.json`.

## Legal

The source is licensed under GPL-3.0-or-later. See `LICENSE`, `LICENSES/`, and `THIRD_PARTY.md`. [UPSTREAM.md](UPSTREAM.md) records source provenance and attribution. See [TERMS.md](TERMS.md) and [PRIVACY.md](PRIVACY.md) for the online features.
