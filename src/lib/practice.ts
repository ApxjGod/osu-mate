/* practice.ts: the parts of a chart to practise. Which one was picked is kept for each difficulty, on this
 * computer only. */
import { barStart, nextBeat } from "./beats";
import { firstFrom } from "./sorted";
import type { ChartData, PatternName } from "./types";

/** Song time, ms. */
export interface Section {
  a: number;
  b: number;
}

/** saved by earlier versions too, so this stays: { difficulty: { a, b } } */
const KEY = "osu-mate.practice";
/** as many difficulties are remembered */
const MOST = 400;

const isSection = (value: unknown): value is Section => {
  const { a, b } = (value ?? {}) as Partial<Section>;
  return Number.isFinite(a) && Number.isFinite(b) && b! > a!;
};

function remembered(): Map<string, Section> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return new Map(Object.entries(saved ?? {}).filter((entry): entry is [string, Section] => isSection(entry[1])));
  } catch {
    return new Map();
  }
}

export function savedSection(mapId: string): Section | null {
  return remembered().get(mapId) ?? null;
}

export function saveSection(mapId: string, section: Section | null): void {
  const all = remembered();
  all.delete(mapId);
  if (section) all.set(mapId, { a: Math.round(section.a), b: Math.round(section.b) });
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...all].slice(-MOST))));
  } catch {
    // there's no room for it, or none at all: then it's only there until the app closes
  }
}

/** how long the hardest part is, s */
const LONG = 16;
/** what notes of another pattern count when one is asked for */
const OTHER = 0.3;
/** a part doesn't begin further than this before its first notes, only to have a whole bar, ms */
const EARLIER = 4000;

/** Where the most notes are for about 16 seconds, from the start of a bar. `pattern`: the most of that one. */
export function hardest({ analysis, beats }: ChartData, pattern?: PatternName | null): Section {
  const { density, windows, start, end } = analysis;
  const weights = density.map((notes, second) => (pattern && windows && windows[second] !== pattern ? notes * OTHER : notes));
  const seconds = Math.min(LONG, weights.length);
  let sum = weights.slice(0, seconds).reduce((all, notes) => all + notes, 0);
  let best = { sum, from: 0 };
  for (let from = 1; from + seconds <= weights.length; from++) {
    sum += weights[from + seconds - 1] - weights[from - 1];
    // sums of parts of notes are never quite exact
    if (sum > best.sum + 1e-9) best = { sum, from };
  }
  const first = start + best.from * 1000;
  const last = Math.min(end + 500, first + seconds * 1000);
  const bar = Math.max(0, barStart(beats, first));
  const a = first - bar > EARLIER ? first : bar;
  const beat = nextBeat(beats, last)?.time ?? last;
  return { a, b: Math.max(a + 2000, beat > end + 1500 ? end + 500 : beat) };
}

/** How many objects begin in a part. */
export const notesIn = ({ notes }: ChartData, { a, b }: Section): number => firstFrom(notes, b, 3) - firstFrom(notes, a, 3);
