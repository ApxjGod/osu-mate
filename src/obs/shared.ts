/* shared.ts: small things that several of the pages for OBS need. */
import { type Rank, rankInfo } from "../lib/format";
import type { ObsMap } from "../lib/obs-parts";
import { colorFromImage, deriveAccent } from "../ui/theme";
import { artUrl, options, parts } from "./link";

/** as tosu and osu!'s website write them, from D up */
const NAMES = [["D"], ["C"], ["B"], ["A"], ["S"], ["SH"], ["X", "SS"], ["XH", "SSH"]];
export const rankNamed = (name: string | null | undefined): Rank | null => (name ? rankInfo(NAMES.findIndex((names) => names.includes(name))) : null);

/** A map's stars at the speed it's played at. */
export function starsAt({ sr, srDt, srHt }: ObsMap, rate: number): number | null {
  if (rate > 1.25) return srDt || sr;
  return (rate < 0.9 && srHt) || sr;
}

/** A number from the address, if it's there and one. */
export function option(name: string, normal: number, least: number, most: number): number {
  const given = Number.parseFloat(options.get(name) ?? "");
  return Number.isNaN(given) ? normal : Math.max(least, Math.min(most, given));
}

let wanted: string | null = null;
/** The page's colours from a map's picture, or osu!mate's own. */
export async function colourFrom(bg: string | null): Promise<void> {
  wanted = bg;
  const own = parts.config?.accent ?? "#8b7cff";
  const colour = (bg && (await colorFromImage(artUrl(bg, 320)))) || own;
  if (wanted !== bg) return;
  const { accent, ink, onAccent } = deriveAccent(colour);
  for (const [name, value] of [["--accent", accent], ["--accent-ink", ink], ["--on-accent", onAccent]]) document.documentElement.style.setProperty(name, value);
}

/** Tells whether a key is another one than last time. */
export function news(): (key: string) => boolean {
  let last: string | null = null;
  return (key) => last !== (last = key);
}
