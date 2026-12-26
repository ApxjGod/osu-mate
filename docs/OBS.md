# osu!mate in OBS

How the pages for OBS work, for whoever changes them. What tosu says is in [tosu.md](tosu.md).

## The parts

- `src-tauri/src/overlay.rs` serves everything on 127.0.0.1 while it's switched on in Settings, Stream & OBS:
  the match scoreboard on `/`, the pages below on `/obs/<page>`, pictures and songs that a page was told about,
  and `/obs/events`, on which it passes on what changed.
- `src/views/stream/` is the app's side: `feed.ts` tells the pages about the map, the tries, the session and the
  settings, `scoreboard.ts` about the match, `obs.ts` talks to OBS itself (scenes, clips).
- `src/obs/` are the pages. What osu! does they hear from tosu directly (`live.ts`), since the app's window is
  slowed down behind the game.
- `src/lib/obs-parts.ts` has the shape of everything that's told.

## The pages

| Address | What it is | In the address |
|---|---|---|
| `/obs/stage` | the visualizer | `style`, `bg=none`, `title`, `stats`, `react` (0 or 1), `idle=1` |
| `/obs/hud` | the live overlay | |
| `/obs/card` | the song card, as a map starts | `delay`, `hold` (seconds), `side=right` |
| `/obs/session` | the session card, for a break | `bg=cover` |

All of them are made for a source of 1920 × 1080 and grow and shrink with it.

- **Live overlay.** Each part is where it was put in the app (`src/views/hud-editor.ts`, `src/lib/hud-layout.ts`),
  held at the side it's closest to. They come in when the playfield does, not while the map is loaded. What
  osu!'s results show as well goes there. Failing counts as the end, though tosu still says that osu! plays.
- **The progress line** has a dot where each try before ended, a flag on the place where most of them did, and a
  mark at the furthest. The flag lights up 6 s before.
- **Song card.** Trying the same map again doesn't bring it back unless one was away for 10 s.
- **Session card.** A session goes back to the last pause of an hour, or to "New session".
- **Clips.** OBS's replay buffer is saved about 3 s after a full combo, a new best or a close pass (under 10 %
  health at some point, or the first pass after 3 fails).
- **Scenes** are only switched while one of the chosen ones is on, so that one picked by hand stays.

## Trying it without osu! and OBS

    npm run dev:browser
    node scripts/preview/tosu.mjs 24060
    node scripts/preview/obs.mjs

In the preview's console: `localStorage["osu-mate-preview-tosu"] = "ws://127.0.0.1:24060/websocket/v2"`. Then switch
on "Follow osu!" and the sources, and open `/obs.html?view=hud&osumate=preview` in a second tab.
