# osu!mate

osu!mate is a Windows desktop beatmap library and practice app based on [Fumen](https://github.com/DerTesti/fumen), distributed under the upstream GPL-3.0-or-later license. osu!mate does not use Fumen's hosted services.

## osu! sign-in

Create an OAuth application in your osu! account settings. Set its application callback URL exactly to:

```text
http://127.0.0.1:42831/callback
```

Open osu!mate → Settings → osu!. Enter the OAuth application's Client ID and Client Secret and save. The secret is encrypted for the current Windows user and is not included in the app or its releases. Then choose **Log in with osu!**. Login, token refresh, profile, and score requests go directly to `osu.ppy.sh`.

If a Client Secret was pasted or published anywhere, reset it in osu! account settings before using it.

Cloud score and collection sync are disabled because they require a server. Local collections, scores, map search, and downloads continue to work. Beatmap downloads use community mirror services directly.

## Build on Windows

Requirements: Windows 10/11 x64, Node.js 22+, Rust stable with the MSVC target, Visual Studio C++ Build Tools and Windows SDK, and the .NET 8 SDK. WebView2 is needed to run the app.

```powershell
npm ci
npm run sidecar
npm run tauri -- build
```

The installer is written under `src-tauri/target/release/bundle/nsis/`.

## In-app updates

The Settings update check reads the latest signed release from this repository. Releases are built by `.github/workflows/release.yml` when a `v*` tag is pushed.

Before publishing, add a GitHub Actions repository secret named `TAURI_SIGNING_PRIVATE_KEY` containing the private key generated for this app. Keep the matching key file private and backed up; it is not included in this repository. The public verification key is in `src-tauri/tauri.conf.json`.

To publish a version, update the version in `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, and `src-tauri/tauri.conf.json`, then push a matching tag such as `v1.5.10`.

## License and attribution

The source is licensed under GPL-3.0-or-later. See `LICENSE`, `LICENSES/`, and `THIRD_PARTY.md`. The upstream Fumen README is preserved in `README-FUMEN.md`.
