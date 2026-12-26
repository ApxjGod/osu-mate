/* why-hard.ts — what makes a map harder than others with its stars: where it stands out among the
 * library's maps around the same rating, and what its densest part is made of. */
import { hardest, type Section } from "./practice";
import { kindAt, type MissKind } from "./replay-stats";
import type { ChartData, MapRow } from "./types";

export type Trait = "bpm" | "length" | "density" | "ar" | "cs" | "od" | "holds";
export interface Reason {
  trait: Trait;
  value: number;
  /** the share of similar maps below it, 0–1 */
  above: number;
}

const perSecond = (m: Pick<MapRow, "objects" | "length">): number => (m.length > 0 ? m.objects / (m.length / 1000) : 0);
const TRAITS: Record<Trait, (m: MapRow) => number> = {
  bpm: (m) => m.bpm,
  length: (m) => m.length,
  density: perSecond,
  ar: (m) => m.ar,
  cs: (m) => m.cs,
  od: (m) => m.od,
  holds: (m) => (m.objects ? m.holds / m.objects : 0),
};
/** which of them mean something in each ruleset (osu!mania's CS is its keys) */
const USES: Trait[][] = [["density", "bpm", "ar", "cs", "length", "od"], ["density", "bpm", "length", "od"], ["density", "bpm", "ar", "cs", "length"], ["density", "bpm", "holds", "length", "od"]];

/** Where a map stands out among those within half a star of it (at least 20 of them). */
export function reasons(m: MapRow, maps: readonly MapRow[], max = 3): Reason[] {
  const like = maps.filter((x) => x.mode === m.mode && x.set !== m.set && Math.abs(x.sr - m.sr) <= 0.5 && (m.mode !== 3 || Math.round(x.cs) === Math.round(m.cs)));
  if (like.length < 20) return [];
  return (USES[m.mode] ?? [])
    .map((trait) => {
      const value = TRAITS[trait](m);
      // equal ones count half: everything on AR 9 isn't "higher than the rest"
      const above = like.reduce((n, x) => { const v = TRAITS[trait](x); return n + (v < value ? 1 : v === value ? 0.5 : 0); }, 0) / like.length;
      return { trait, value, above };
    })
    .filter((r) => r.above >= 0.75)
    .sort((a, b) => b.above - a.above)
    .slice(0, max);
}

export interface HardPart {
  section: Section;
  /** objects a second in it, and over the whole map */
  dense: number;
  usual: number;
  /** osu!: what most of it is */
  kind: MissKind | null;
}

export function hardPart(d: ChartData): HardPart | null {
  if (!d.analysis.density.length) return null;
  const section = hardest(d);
  const count = new Map<MissKind, number>();
  let n = 0;
  for (let i = 0; i < d.notes.length; i += 3) {
    const at = d.notes[i];
    if (at < section.a || at > section.b) continue;
    n++;
    if (d.osu) {
      const k = kindAt(d, at);
      count.set(k, (count.get(k) ?? 0) + 1);
    }
  }
  const top = [...count].sort((a, b) => b[1] - a[1])[0];
  return { section, dense: n / Math.max(1, (section.b - section.a) / 1000), usual: d.analysis.npsAvg, kind: top && top[0] !== "other" && top[1] >= n * 0.4 ? top[0] : null };
}
