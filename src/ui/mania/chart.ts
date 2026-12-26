/* chart.ts: an osu!mania chart for the playfield, and what became of everything on it: autoplay plays it,
 * or a replay does. */
import { MISS, PERFECT, type ManiaReplay, type Result } from "../../lib/replay";
import { firstAfter } from "../../lib/sorted";
import type { ChartData } from "../../lib/types";
import { Combo } from "../flashlight";

/** how many numbers there are for each note, and for each timing point */
const FIELDS = 3;

/** Autoplay lets a note go this long after it was hit, ms, or after this much of the way to the next one. */
const LETS_GO = { after: 20, share: 0.9 };

/** nobody has this many bars; a beatmap with a broken timing point might */
const MOST_BARS = 100_000;
/** times this close to a whole ms are meant to be one */
const NEARLY = 1e-3;

export interface Note {
  column: number;
  time: number;
  /** when a hold ends; the same as `time` for others */
  end: number;
  /** when it's done with; Infinity if it was missed and stays */
  goneAt: number;
  /** when a hold was held down */
  held: readonly (readonly [from: number, to: number])[];
}

/** What a key was last up to. */
export interface KeyState {
  down: boolean;
  /** -Infinity if it never was */
  pressed: number;
  released: number;
}

export interface Bar {
  time: number;
  /** the first of a timing point's bars */
  major: boolean;
}

export const isHold = ({ time, end }: Note): boolean => end > time;

export class ManiaChart {
  readonly keys: number;
  /** when autoplay's combo goes up */
  readonly beats: readonly number[];
  readonly bars: readonly Bar[];
  readonly barTimes: Float64Array;

  notes!: readonly Note[];
  times!: Float64Array;
  /** how long the longest hold is, ms */
  longest!: number;
  /** when each column's key went down and up again, in turns */
  strokes!: readonly Float64Array[];
  /** when something was hit in each column */
  hits!: readonly Float64Array[];
  combo!: Combo;
  private judged!: { times: Float64Array; results: Result[] };

  constructor(private readonly data: Pick<ChartData, "keys" | "notes" | "beats">) {
    this.keys = data.keys;
    this.playedBy(null);
    this.beats = this.notes.flatMap((note) => (isHold(note) ? [note.time, note.end] : [note.time]));
    this.bars = barsOf(data.beats, this.notes.reduce((last, { end }) => Math.max(last, end), 0));
    this.barTimes = Float64Array.from(this.bars, ({ time }) => time);
  }

  /** What happens to everything from now on: a replay's play, or autoplay's. */
  playedBy(replay: ManiaReplay | null): void {
    // a mod may have made notes out of the holds
    const flat = replay?.notes ?? this.data.notes;
    this.notes = Array.from({ length: Math.floor(flat.length / FIELDS) }, (_, i): Note => {
      const [time, column, length] = [0, 1, 2].map((field) => flat[i * FIELDS + field]);
      const end = time + Math.max(0, length);
      if (!replay) return { column, time, end, goneAt: end, held: [[time, end]] };
      return { column, time, end, goneAt: replay.gone(i), held: replay.holds.get(i) ?? [] };
    });
    this.times = Float64Array.from(this.notes, ({ time }) => time);
    this.longest = this.notes.reduce((most, { time, end }) => Math.max(most, end - time), 0);

    const columns = Array.from({ length: this.keys }, (_, column) => this.notes.filter((note) => note.column === column));
    this.strokes = replay ? replay.presses : columns.map(strokesFor);
    const judged = replay
      ? replay.judgements.map(({ time, result, col }) => ({ time, result, column: col }))
      : columns.flatMap((notes, column) => notes.flatMap((note) => (isHold(note) ? [note.time, note.end] : [note.time])).map((time) => ({ time, result: PERFECT as Result, column })));
    judged.sort((a, b) => a.time - b.time);
    this.judged = { times: Float64Array.from(judged, ({ time }) => time), results: judged.map(({ result }) => result) };
    this.hits = columns.map((_, column) => Float64Array.from(judged.filter((j) => j.column === column && j.result !== MISS), ({ time }) => time));
    this.combo = new Combo(judged.map(({ time, result }) => [time, result === MISS ? -1 : 1]));
  }

  key(column: number, t: number): KeyState {
    const strokes = this.strokes[column];
    const past = firstAfter(strokes, t);
    const [last, before] = [strokes[past - 1] ?? -Infinity, strokes[past - 2] ?? -Infinity];
    const down = past % 2 === 1;
    return down ? { down, pressed: last, released: before } : { down, pressed: before, released: last };
  }

  /** The last result by then. */
  verdict(t: number): { time: number; result: Result } | null {
    const i = firstAfter(this.judged.times, t) - 1;
    return i < 0 ? null : { time: this.judged.times[i], result: this.judged.results[i] };
  }
}

/** How autoplay presses a column's key. */
function strokesFor(notes: readonly Note[]): Float64Array {
  const strokes: number[] = [];
  for (const [i, note] of notes.entries()) {
    const gap = (notes[i + 1]?.time ?? Infinity) - note.end;
    const release = isHold(note) ? note.end : note.end + (gap > LETS_GO.after ? LETS_GO.after : gap * LETS_GO.share);
    const last = strokes.length - 1;
    // it never came up in between
    if (strokes[last] >= note.time) strokes[last] = Math.max(strokes[last], release);
    else strokes.push(note.time, release);
  }
  return Float64Array.from(strokes);
}

/** A line for each bar, up to the first one after the last note. */
function barsOf(points: readonly number[], lastEnd: number): Bar[] {
  const bars: Bar[] = [];
  for (let at = 0; at < points.length; at += FIELDS) {
    const [from, beat, meter] = points.slice(at, at + FIELDS);
    const count = meter || 4;
    const length = beat * count;
    if (!(length > 0)) continue;
    const until = points[at + FIELDS] ?? lastEnd + length;
    let time = from;
    for (let i = 0; time < until + NEARLY && bars.length < MOST_BARS; i++, time += length) {
      const whole = Math.round(time);
      bars.push({ time: Math.abs(time - whole) < NEARLY ? whole : time, major: i % count === 0 });
    }
  }
  return bars.sort((a, b) => a.time - b.time);
}
