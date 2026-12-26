/* sample.ts: a map and tries to arrange the live overlay with (hud-editor.ts): a map of one's own, and made-up
 * tries that mostly ended at one place. */
import { loadChart } from "../../lib/charts";
import type { ObsMap, ObsTries } from "../../lib/obs-parts";
import { store } from "../../lib/store";
import { follow } from "../../lib/tosu-follow";
import type { MapRow } from "../../lib/types";
import { DEMO_LAST, DEMO_MD5 } from "../../obs/arranged";
import { player } from "../../player";
import { describe, rowOf } from "./feed";

const BEST = { score: 610_000, accuracy: 0.9621, rank: "A", pp: 196 };
const ENDS = [0.12, 0.3, 0.33, 0.34, 0.36, 0.37, 0.5, 0.55, 0.58];
const SPOT = { a: 0.31, b: 0.37 };
const GIVEN_UP = 2;

const TRIES: ObsTries = {
  md5: DEMO_MD5, count: ENDS.length + GIVEN_UP, sincePass: ENDS.length + GIVEN_UP, passes: 0, fails: ENDS.length, left: GIVEN_UP, best: null,
  ends: ENDS, furthest: Math.max(...ENDS),
  spot: { a: SPOT.a * DEMO_LAST, b: SPOT.b * DEMO_LAST, stops: ENDS.filter((end) => end >= SPOT.a && end <= SPOT.b).length },
};

/** What plays in osu!mate or osu!, else one with a picture. */
async function anyMap(): Promise<MapRow | undefined> {
  const { maps = [], sets = [] } = store.snap ?? {};
  const playing = player.now && maps[player.now.map];
  if (playing) return playing;
  const inOsu = follow.latest?.md5 && (await rowOf(follow.latest.md5));
  if (inOsu) return inOsu.map;
  const pictured = maps.filter((map) => map.bg || sets[map.set].bg);
  return pictured.find(({ mode }) => mode === 3) ?? pictured[0] ?? maps[0];
}

export async function demoParts(): Promise<{ map: ObsMap | null; tries: ObsTries }> {
  const map = await anyMap();
  if (!map) return { map: null, tries: TRIES };
  const chart = await loadChart(map.id).catch(() => null);
  const shown = describe(DEMO_MD5, { map, set: store.snap!.sets[map.set] }, null);
  return { tries: TRIES, map: { ...shown, best: BEST, beats: chart?.beats ?? [], kiai: chart?.kiai ?? [] } };
}
