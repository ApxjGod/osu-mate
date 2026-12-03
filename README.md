# osu!mate

osu!mate is a Windows desktop beatmap library and practice app based on [Fumen](https://github.com/DerTesti/fumen), distributed under the upstream GPL-3.0-or-later license. osu!mate does not use Fumen's hosted services.

## osu! sign-in

osu!mate has a shared OAuth application. Its client secret stays in osu!mate's Cloudflare Worker and is never shipped in the desktop app. The Worker handles osu!'s authorization-code exchange and token refresh; osu!mate stores tokens locally, encrypted for the current Windows user, and sends osu! API requests directly to `osu.ppy.sh`.

For deployment, follow [oauth-worker/README.md](oauth-worker/README.md). Set the osu! OAuth callback to the deployed Worker URL plus `/oauth/callback`, then add the Worker base URL as the GitHub Actions variable `OSU_MATE_OAUTH_API_URL`. Once configured, users choose **Log in with osu!** and approve osu!mate in osu!'s browser page. They do not enter OAuth credentials in app Settings.

If the OAuth secret has been pasted or published, reset it in osu! account settings before deploying the Worker.

Cloud score and collection sync are disabled because they require a server. Local collections, scores, map search, and downloads continue to work. Beatmap downloads use community mirror services directly.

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

Before publishing, add a GitHub Actions repository secret named `TAURI_SIGNING_PRIVATE_KEY` containing the private key generated for this app. Keep the matching key file private and backed up; it is not included in this repository. The public verification key is in `src-tauri/tauri.conf.json`.

To publish a version, update the version in `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, and `src-tauri/tauri.conf.json`, then push a matching tag such as `v1.5.10`.

## License and attribution

The source is licensed under GPL-3.0-or-later. See `LICENSE`, `LICENSES/`, and `THIRD_PARTY.md`. `README-FUMEN.md` retains the upstream product overview for reference.
