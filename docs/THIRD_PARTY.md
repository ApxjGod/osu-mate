# What osu!mate has from others

osu!mate has to agree with osu! on a lot: where a slider goes, how many stars a map has, when a note counts as hit. For that, parts of it follow the code of other projects, written again in Rust or TypeScript. All of those have the MIT licence, whose texts are in [licenses](licenses) or next to the code. They stay under those licences; osu!mate itself has [its own](../LICENSE).

## [osu!](https://github.com/ppy/osu) by ppy Pty Ltd

[Licence](licenses/osu.txt)

| In osu!mate | In osu!lazer |
| --- | --- |
| `src-tauri/src/stars.rs` | stars in osu!mania, at every rate |
| `src-tauri/src/osu.rs` | reading beatmaps, sliders and their ticks |
| `src-tauri/src/taiko.rs`, `src-tauri/src/catch.rs` | osu! maps turned into osu!taiko and osu!catch |
| `src-tauri/src/hitsounds.rs` | which sound belongs to a note |
| `src-tauri/src/replay.rs` | reading replays |
| `src/lib/replay.ts`, `src/lib/osu-replay.ts`, `src/lib/taiko-replay.ts`, `src/lib/catch-replay.ts` | judging them |
| `src/lib/skin/ini.ts` | reading `skin.ini` |
| `src/ui/osu`, `src/ui/taiko`, `src/ui/catch`, `src/ui/mania` | the playfields, and the looks of legacy, argon and triangles skins |
| `src/lib/vis/storyboard.ts` | storyboards |

The pictures and sounds of lazer's own skins don't come with osu!mate. It takes them from the lazer on your computer.

## [osu-framework](https://github.com/ppy/osu-framework) by ppy Pty Ltd

[Licence](licenses/osu-framework.txt)

| In osu!mate | In osu-framework |
| --- | --- |
| `src-tauri/src/curve.rs` | the curves of sliders |
| `src/lib/vis/easings.ts` | the easings of storyboards |

## [Etterna](https://github.com/etternagame/etterna)

[Licence](licenses/etterna.txt)

- MinaCalc, version 527, is in `src-tauri/minacalc` as it is, with [its licence](../src-tauri/minacalc/LICENSE). Its sources and the C functions around it are those of [minacalc-sys](https://crates.io/crates/minacalc-sys) (MIT). `src-tauri/src/msd.rs` uses it.
- `src-tauri/src/wife.rs` has the curve of Wife3. How osu!'s judgements become a Wife percentage is osu!mate's own idea.
- `src/lib/skills` makes many plays into one skill the way Etterna does, with the two best rates of each chart.

## [mania-tracker](https://github.com/Manolo-dl/mania-hub) by aleju03

[Licence](licenses/mania-tracker.txt)

`src-tauri/src/vibro.rs` finds vibro by its rules and limits: those in `algorithms/vibro` (version 11 of the sections), and the one for stacked notes in `dan-eligibility.ts`.

## [ManiaMapAnalyser](https://github.com/LeoBlackMT/osumania_map_analyser) by Leo_Black

[Licence](../src-tauri/src/mania/LICENSE)

`src-tauri/src/mania` names patterns and estimates dans as it does. ManiaMapAnalyser itself builds on [Interlude](https://github.com/YAVSRG/YAVSRG), [Star-Rating-Rebirth](https://github.com/sunnyxxy/Star-Rating-Rebirth) by Sunny and [Daniel](https://thebagelofman.github.io/Daniel/).

## Libraries

The Rust and npm packages that osu!mate uses are listed in `src-tauri/Cargo.toml` and `package.json`, and each comes with its licence. Stars and pp come from [rosu-pp](https://github.com/MaxOhn/rosu-pp) by MaxOhn, in the fork [rosu-pp-gemini](https://github.com/Raregendary/rosu-pp-gemini) (both MIT). The font is Instrument Sans.
