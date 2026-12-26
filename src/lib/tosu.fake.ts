/* tosu.fake.ts: messages from tosu, for tests. */
import type { TosuNow, TosuPlay } from "./tosu";

export type Said = Partial<Omit<TosuNow, "play">> & { play?: Partial<TosuPlay> };

export const MAP = "0123456789abcdef".repeat(2);

/** A message with only `said` in it that matters. */
export function message({ play, ...said }: Said = {}): TosuNow {
  return {
    client: "lazer", state: 2, md5: MAP, beatmapId: 0, setId: 0, title: "Title", artist: "Artist", version: "Hard", mode: 3, keys: 4,
    firstObject: 1000, lastObject: 61_000, mapCombo: 1200, live: 0, paused: false, inBreak: false, rate: 1, pitch: false, results: null,
    ...said,
    play: {
      player: "me", me: "me", mods: "", modList: [], score: 0, accuracy: 100, pp: null, rank: "", combo: 0, maxCombo: 0, health: 100, failed: false,
      judges: { geki: 0, n300: 0, katu: 0, n100: 0, n50: 0, miss: 0 }, hits: 0, misses: 0, breaks: 0, ...play,
    },
  };
}

/** A map from being picked until it goes: the menu's music is still on while it loads. */
export const STARTING: Said[] = [{ state: 5, live: 40_000 }, { live: 40_150 }, { live: -900 }, { live: -750 }];

/** It's played from one time to another, with everything hit. */
export function playing(from: number, to: number, said: Said = {}, step = 150): Said[] {
  const count = Math.floor((to - from) / step) + 1;
  return Array.from({ length: count }, (_, i) => {
    const live = from + i * step;
    const hits = Math.max(1, Math.round(live / 150) + 1);
    return { live, ...said, play: { combo: i, maxCombo: i, hits, ...said.play } };
  });
}
