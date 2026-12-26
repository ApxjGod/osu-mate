<div align="center">

<img src=".github/assets/icon.png" width="112" alt="">

# osu!mate

**Your osu! library, plays and practice in one Windows app.**

[Download](https://github.com/ApxjGod/osu-mate/releases/latest) · [What's new](https://github.com/ApxjGod/osu-mate/releases) · [Report a problem](https://github.com/ApxjGod/osu-mate/issues)

</div>

## What it does

- **Library:** search, sort and collect your maps from osu!lazer and osu!stable.
- **Browse:** find maps and skins online, listen to them, and add them to osu!. Links from osu!Collector become a collection.
- **Skills and training:** see what you're good at and get maps that practise the rest.
- **PP maps:** find maps that fit your level.
- **History:** your plays, sessions, goals and yearly recap.
- **Friends:** send challenges and keep a snipe list for each friend.
- **Companion:** a small window with your last play and session, and overlays for OBS.

In English and German.

## Install

1. Download the `setup.exe` from the [latest release](https://github.com/ApxjGod/osu-mate/releases/latest).
2. Run it and open osu!mate. It finds your osu! by itself.

It needs Windows 10 or 11 (64-bit) and updates itself from inside the app.

## Your data

Your library, collections and history stay on your PC. Signing in to osu! is optional and happens on osu!'s own page. Maps come from public community mirrors. More in [Privacy](PRIVACY.md) and [Terms](TERMS.md).

## Project layout

| Folder | What's in it |
| --- | --- |
| [`src`](src) | the interface (TypeScript) |
| [`src-tauri`](src-tauri) | the app's core (Rust, Tauri) |
| [`sidecar`](sidecar) | helpers that read and write osu!lazer's library (.NET) |
| [`oauth-worker`](oauth-worker) | the osu! sign-in service |
| [`scripts`](scripts) | build, release and test tools |
| [`docs`](docs) | [building](docs/BUILDING.md), [OBS](docs/OBS.md), [tosu](docs/tosu.md), [credits](docs/CREDITS.md) |

## Licence

Copyright (c) 2026 ApxjGod, all rights reserved: osu!mate is free to use, but its code may not be reused without permission. The details are in the [licence](LICENSE). Code that follows other projects is listed in [third-party code](docs/THIRD_PARTY.md); see also [Credits](docs/CREDITS.md). osu!mate is a fan project and not affiliated with ppy or osu!.
