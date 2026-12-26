/* retime.ts: when a chart's sounds are heard in a replay: as its notes were hit, not when they should have
 * been. */
import { firstFrom } from "./sorted";

export interface Press {
  /** when the note should have been hit */
  note: number;
  /** when it was; null if never */
  at: number | null;
}

/** a sound this close to a note belongs to it, ms */
const CLOSE = 2;

/** Tells when a sound is heard: null for not at all. Those that belong to no note, such as a slider's end or
 * a storyboard's, stay where they are. */
export function heardAt(presses: readonly Press[]): (time: number) => number | null {
  const sorted = [...presses].sort((a, b) => a.note - b.note);
  const notes = sorted.map(({ note }) => note);
  return (time) => {
    const from = firstFrom(notes, time - CLOSE);
    let to = from;
    while (notes[to] <= time + CLOSE) to++;
    if (from === to) return time;
    // which of a chord's notes it belongs to can't be told: it comes with the first
    const hit = sorted.slice(from, to).flatMap(({ at }) => (at === null ? [] : [at]));
    return hit.length ? Math.min(...hit) : null;
  };
}
