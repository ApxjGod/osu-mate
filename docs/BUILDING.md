# Building osu!mate

## What you need

Windows 10 or 11 (x64), Node.js 22 or newer, stable Rust with the MSVC target, the Visual Studio C++ Build Tools with the Windows SDK, and the .NET 8 SDK. The app itself needs WebView2, which Windows 11 has already.

## Run it

```powershell
npm ci
npm run sidecar
npm run tauri -- dev
```

## Build the installer

```powershell
$env:OSU_MATE_OAUTH_API_URL = "https://your-osu-mate-oauth-worker.workers.dev"
npm run tauri -- build
```

The installer ends up in `src-tauri/target/release/bundle/nsis/`.

## Test it

```powershell
npm run typecheck
npm run test:ui
cargo test --manifest-path src-tauri/Cargo.toml
```

## Sign in with osu!

A small Cloudflare Worker keeps the osu! OAuth client secret, so the app never contains it. [oauth-worker/README.md](../oauth-worker/README.md) explains how to set it up. Its address goes into the GitHub Actions variable `OSU_MATE_OAUTH_API_URL`.

## Release

1. Add the new version to `src/lib/changelog.json`.
2. On `main`, run `npm run release -- patch` (or `minor`, or a version number).

Pushing the `v*` tag makes GitHub build, sign and publish the installer. That needs the repository secret `TAURI_SIGNING_PRIVATE_KEY`; the public key is in `src-tauri/tauri.conf.json`.
