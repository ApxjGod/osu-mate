/* skills-left-out.ts: charts the player doesn't want in their skills, for example because MinaCalc rates them too
 * high. They're kept with a name, as they can be deleted, and by their notes, so that all speeds of one go. */
import { displayArtist, displayTitle } from "./format";
import { chartKey, type LeftOut } from "./skills";
import { setPrefs, store } from "./store";
import type { MapRow } from "./types";

const kept = (): typeof store.prefs.skillsLeftOut => store.prefs.skillsLeftOut ?? {};
let last: { of: unknown; keys: LeftOut } | null = null;

/** As long as nothing changes it's the same set, so what's worked out with it can be kept. */
export function leftOutNow(): LeftOut {
  const of = store.prefs.skillsLeftOut;
  if (!last || last.of !== of) last = { of, keys: new Set(Object.keys(kept())) };
  return last.keys;
}

/** The latest first. */
export const leftOutList = (): { key: string; name: string; at: number }[] =>
  Object.entries(kept()).map(([key, { name, at }]) => ({ key, name, at })).sort((a, b) => b.at - a.at);

/** Gives back the name it's kept with. */
export function leaveOut(map: MapRow): string {
  const set = store.snap?.sets[map.set];
  const name = set ? `${displayArtist(set, false)} - ${displayTitle(set, false)} [${map.version}]` : map.version;
  setPrefs({ skillsLeftOut: { ...kept(), [chartKey(map)]: { name, at: Date.now() } } });
  return name;
}
export function countAgain(...keys: string[]): void {
  setPrefs({ skillsLeftOut: Object.fromEntries(Object.entries(kept()).filter(([key]) => !keys.includes(key))) });
}
