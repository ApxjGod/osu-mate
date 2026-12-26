# How tosu tells what happens in osu!lazer

What `src/lib/tosu.ts`, `src/lib/tosu-follow.ts` and `src/obs/live.ts` rely on. Measured in November 2026 with tosu 4.26.3 and osu!lazer 2026.1005.0, in osu!mania.

## Messages

`/websocket/v2` sends one about every 150 ms, `/websocket/v2/precise` one every second at that time.

| Field | What it says |
| --- | --- |
| `state.number` | 5 in song select, 2 while playing, 7 on the results |
| `beatmap.time.live` | the time of the song in ms, whatever plays it |
| `game.paused` | the time hasn't moved since the last message. That's so in the pause menu, after a fail, at times while a map loads, and late on the results |
| `play` | score, accuracy (0 to 100), judgements, combo, rank, pp, unstable rate and how far off each hit was. It begins anew with each try |
| `play.failed` | true as soon as there's no health left; the state stays 2 |
| `play.mods` | the mods with their rate, also those chosen in song select. A change is there within 200 ms |
| `resultsScreen` | the score that's shown |
| `keys` (precise) | `k1`, `k2`, `m1` and `m2`: down or not, and how often. Not the columns of osu!mania |
| `session.playCount` | always 0 in lazer |

## When a map begins

The state becomes 2 while the menu's music still plays, so for two or three seconds the time is that of the preview. Then lazer stops the song and jumps back to the start of the map: to 0, or earlier if the first note, the storyboard or the lead-in need it. **That jump is the beginning**, as the playfield comes in with it.

If the first note comes less than two seconds into the song, the time then stands still at the start until those two seconds are over, and `game.paused` is true although nothing is paused. So the time moving is no sign of the beginning, and standing still is no sign of a pause.

## How a try ends

| What happens | How it looks |
| --- | --- |
| Pass | `game.paused`, then state 7. About 100 ms later `resultsScreen` is filled |
| Fail | `play.failed`, then `game.paused`. The time still creeps on a little |
| Retry | the state stays 2, `play.failed` is false again, health is full, accuracy 0, and the time jumps back. It can land after the intro |
| Quit | state 5 without a 7 before it. `play.failed` tells whether it was after a fail |

On the results, `resultsScreen` changes to older scores when the player looks at them. Only the first `scoreId` there is the new play. Back in song select it's empty after about 200 ms.
