/* host.ts: where a visualizer has its song from. In osu!mate that's the player; in OBS it's osu! itself. */
import { DEFAULT_PREFS, setPrefs, store } from "../../lib/store";
import type { VisPrefs } from "../../lib/types";
import type { FeelFrame } from "../../lib/vis/feel";
import type { AnalyserSet } from "../../lib/vis/sound";
import type { Place } from "./scene";

export interface VisHost {
  prefs(): VisPrefs;
  /** what there's room for, if not everything */
  place?(): Partial<Place>;
  playing(): boolean;
  rate(): number;
  /** seconds into the song */
  position(): number;
  /** seconds until one hears it */
  latency(): number;
  /** null while there's nothing to hear */
  analysers(): AnalyserSet | null;
  /** the play in osu!, if there's one to follow */
  play(dt: number, now: number): FeelFrame | null;
  artUrl(bg: string, width: number): string;
  timing(map: string): Promise<{ beats: number[]; kiai: number[] }>;
  /** `offset`: the ms of the song at which it starts */
  video(map: string): Promise<{ url: string; offset: number } | null>;
  storyboard?(map: string): Promise<{ osu: string; osb: string | null; url: (name: string) => string | null } | null>;
}

/** The settings; what an older version didn't know yet is as it comes. */
export const visPrefs = (): VisPrefs => ({ ...DEFAULT_PREFS.visualizer, ...store.prefs.visualizer });
export const setVis = (change: Partial<VisPrefs>): void => setPrefs({ visualizer: { ...visPrefs(), ...change } });
