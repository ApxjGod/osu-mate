/* beat.ts: the beat of a song as its beatmap has it. Everything's in milliseconds of the song, so mods that
 * change the speed don't matter here. */

export interface Beat {
  /** another one for every beat of the song */
  key: number;
  /** from 0 on the beat to 1 right before the next */
  phase: number;
  /** which one of its bar, 0 for the first */
  inBar: number;
  /** how long it is, in ms */
  length: number;
  meter: number;
  bpm: number;
}

/** beats of one timing point; no song has more of them */
const PER_POINT = 10_000_000;

/** The beat at a moment. `points` has three numbers for each timing point: when it is, how long its beats are
 * and how many are in a bar. Each one starts a new bar; before the first, its beats are counted backwards. */
export function beatAt(points: readonly number[], ms: number): Beat | null {
  let point = 0;
  for (let next = 1; next * 3 + 2 < points.length && points[next * 3] <= ms; next++) point = next;
  const [from, length, bar] = points.slice(point * 3, point * 3 + 3);
  if (bar === undefined || !(length > 0)) return null;
  const meter = bar > 0 ? bar : 4;
  const beats = (ms - from) / length;
  const count = Math.floor(beats);
  const inBar = count % meter;
  return { key: point * PER_POINT + count, phase: beats - count, inBar: inBar < 0 ? inBar + meter : inBar, length, meter, bpm: 60_000 / length };
}

/** Is that a kiai moment? The sections are given as start, end, start, end… */
export function inKiai(sections: readonly number[], ms: number): boolean {
  // an odd number of borders is behind it: it's inside one
  const next = sections.findIndex((border) => border > ms);
  return next % 2 === 1;
}
