/* demo-chart.ts: made-up notes on a song's beat, to see a skin in a ruleset there are no maps for. */
import { firstAfter } from "../lib/sorted";
import type { ChartData } from "../lib/types";

/** as the Rust side numbers rulesets */
export const [TAIKO, CATCH, MANIA] = [1, 2, 3];
const NOTHING = { start: 0, end: 0, drain: 0, notes: 0, holds: 0, npsAvg: 0, npsPeak: 0, density: [], longestBurst: 0, lanes: [], chords: [0, 0, 0, 0], jackRatio: 0, lnTime: 0, patterns: [], tags: [] } as ChartData["analysis"];
/** ms between notes, at least */
const CLOSEST = 170;
const MOST = 6000;
/** how fast taiko notes come along, times the slowest usual one */
const PACE = 2.6;

/** The times of every half beat, or every whole one if those are too close. */
function halves(beats: readonly number[], to: number): number[] {
  const times: number[] = [];
  const [first = 0, usual = 400] = beats;
  for (let time = first; time < to && times.length < MOST; ) {
    times.push(time);
    const at = Math.max(0, firstAfter(beats, time + 1, 3) - 1) * 3;
    const beat = Math.max(CLOSEST, beats[at + 1] || usual);
    const next = beats[at + 3] ?? Infinity;
    const step = beat / 2 < CLOSEST ? beat : beat / 2;
    time = time + step > next - 1 && next > time + 1 ? next : time + step;
  }
  return times;
}

/** Always the same number for the same `i`, 0 to 1. */
const luck = (i: number): number => ((Math.imul(i + 1, 2654435761) >>> 0) % 1000) / 1000;

function mania(times: number[], keys: number): number[] {
  const notes: number[] = [];
  const free = Array.from({ length: keys }, () => -Infinity);
  times.forEach((time, i) => {
    const step = (times[i + 1] ?? time + 200) - time;
    const count = i % 4 === 0 && keys > 2 ? 2 : 1;
    for (let n = 0; n < count; n++) {
      const open = free.flatMap((until, lane) => (until < time ? [lane] : []));
      if (!open.length) return;
      const lane = open[Math.floor(luck(i * 7 + n) * open.length)];
      const hold = i % 8 === 4 && n === 0 ? step * 3 : 0;
      notes.push(time, lane, hold);
      free[lane] = time + hold + step * 0.9;
    }
  });
  return notes;
}

function taiko(times: number[], beats: readonly number[]): NonNullable<ChartData["taiko"]> {
  const objects: number[] = [];
  const presses: number[] = [];
  times.forEach((time, i) => {
    if (i % 8 === 7) return;
    const [rim, strong] = [luck(i) > 0.55, i % 8 === 0];
    presses.push(time, (rim ? [4, 8, 12] : [1, 2, 3])[strong ? 2 : i % 2], objects.length / 5);
    objects.push(time, +rim, time, +strong, 0);
  });
  return { objects, ticks: [], scroll: [beats[0] ?? 0, PACE], bars: times.flatMap((time, i) => (i % 8 ? [] : [time, 0])), presses };
}

function fruits(times: number[]): NonNullable<ChartData["catch"]> {
  const at = times.map((_, i) => 256 + Math.sin(i * 0.7) * 150 + (luck(i) - 0.5) * 60);
  return {
    scale: 0.7,
    preempt: 750,
    objects: times.flatMap((time, i) => [time, 0, at[i], i % 8 === 7 ? 2 : 0, i, 0]),
    frames: times.flatMap((time, i) => [time, at[i], 0]),
    colours: [[255, 192, 0], [0, 202, 0], [18, 124, 255], [242, 24, 57]],
  };
}

/** `beats`: a chart's; `to`: ms it goes on for; `keys`: in osu!mania. */
export function demoChart(mode: number, beats: readonly number[], to: number, keys = 4): ChartData {
  const times = halves(beats, to);
  const chart: ChartData = { mode, keys: mode === MANIA ? keys : 0, notes: [], beats: [...beats], breaks: [], kiai: [], analysis: { ...NOTHING, end: to }, stars: [] };
  if (mode === MANIA) chart.notes = mania(times, keys);
  else if (mode === TAIKO) chart.taiko = taiko(times, beats);
  else if (mode === CATCH) chart.catch = fruits(times);
  return chart;
}
