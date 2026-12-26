/* beats.ts: the beats of a song, from its chart's timing points: a list of [when, ms for a beat, beats in a
 * bar], one after another. */

/** A stretch of a song with one tempo. */
interface Tempo {
  from: number;
  /** ms */
  beat: number;
  /** beats in a bar */
  meter: number;
  /** when the next one begins */
  to: number;
}

function tempoAt(points: readonly number[], t: number): Tempo | null {
  let i = 0;
  while (points[i + 3] <= t) i += 3;
  const [from, beat, meter = 4] = points.slice(i, i + 3);
  return beat > 0 ? { from, beat, meter: Math.max(1, meter), to: points[i + 3] ?? Infinity } : null;
}

export interface Beat {
  time: number;
  /** a bar begins with it */
  first: boolean;
}

/** a beat this close still counts as being there, ms */
const CLOSE = 0.5;

/** The first beat that isn't before `t`. */
export function nextBeat(points: readonly number[], t: number): Beat | null {
  const tempo = tempoAt(points, t + CLOSE);
  if (!tempo) return null;
  const count = Math.ceil((t - tempo.from) / tempo.beat - 1e-6);
  const time = tempo.from + count * tempo.beat;
  // a new tempo begins with a new bar, however far the last one was
  return time >= tempo.to - 1 ? { time: tempo.to, first: true } : { time, first: count % tempo.meter === 0 };
}

/** The beat nearest to `t`. */
export function nearestBeat(points: readonly number[], t: number): number {
  const tempo = tempoAt(points, t + CLOSE);
  return tempo ? tempo.from + Math.round((t - tempo.from) / tempo.beat) * tempo.beat : t;
}

/** Where the bar `t` is in began. */
export function barStart(points: readonly number[], t: number): number {
  const tempo = tempoAt(points, t + CLOSE);
  if (!tempo) return t;
  const bar = tempo.beat * tempo.meter;
  return tempo.from + Math.floor((t - tempo.from) / bar + 1e-6) * bar;
}

export function bpmAt(points: readonly number[], t: number): number {
  const tempo = tempoAt(points, t);
  return tempo ? 60_000 / tempo.beat : 0;
}
