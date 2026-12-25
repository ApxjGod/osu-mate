/* web-rows.ts — osu!'s maps, from the public catalogue (lib/pp-catalog), in the shape of the
 * library's difficulties, so whatever picks from a library can pick from everything. Pure. */
import type { Row } from "./insights";
import type { PpMap } from "./pp-catalog";
import type { MapRow } from "./types";

/** A difficulty on osu!, with what's needed to show it. */
export interface WebMap {
  set: number;
  beatmap: number;
  title: string;
  artist: string;
  version: string;
  mode: number;
  sr: number;
  bpm: number;
  /** ms */
  length: number;
  ar: number;
  cs: number;
  od: number;
  hp: number;
  /** how often it's been played */
  plays: number;
}
export type WebRow = MapRow & { web: WebMap };

export const webId = (beatmap: number): string => `web:${beatmap}`;

/** `set` is no index into the library: osu!'s set id negated (as in lib/compare). */
export const webRow = (w: WebMap): WebRow => ({
  set: -w.set, id: webId(w.beatmap), onlineId: w.beatmap, version: w.version, mode: w.mode, status: 1,
  sr: w.sr, bpm: w.bpm, length: w.length, objects: 0, holds: 0, hp: w.hp, cs: w.cs, od: w.od, ar: w.ar, web: w,
});

/** The catalogue's difficulties without mods, each once. Its other rows have a mod's star rating. */
export function webRows(catalog: readonly PpMap[], mode: number): WebRow[] {
  const seen = new Set<number>();
  const out: WebRow[] = [];
  for (const r of catalog) {
    if (r.mods !== 0 || !(r.stars > 0 && r.stars < 15) || !(r.length >= 20) || !r.set || !r.beatmap || seen.has(r.beatmap)) continue;
    seen.add(r.beatmap);
    out.push(webRow({
      set: r.set, beatmap: r.beatmap, title: r.title, artist: r.artist, version: r.version, mode, sr: r.stars, bpm: r.bpm,
      length: r.length * 1000, ar: r.ar, cs: r.cs, od: r.od, hp: r.hp, plays: r.plays,
    }));
  }
  return out;
}

export const isWeb = (m: MapRow): m is WebRow => "web" in m && !!m.web;

/** Whether a play is on the difficulty with this id: the library's, or osu!'s (webId), which still
 * fits once the map was added. */
export function isOn(r: Row, id: string): boolean {
  if (r.map?.id === id) return true;
  const online = r.map?.onlineId ?? r.play.beatmapId;
  return !!online && id === webId(online);
}
