/* charts.ts: made-up charts to the preview's songs, for all four rulesets, each with someone who plays it
 * perfectly. */
import type { CatchChartData, ChartAnalysis, ChartData, ChartSounds, DanRating, MapRow, Msd, OsuChartData, OsuSliderData, PatternName, TaikoChartData } from "../../src/lib/types";
import { chance, type Chance } from "./chance";

const PATTERNS: PatternName[] = ["stream", "jumpstream", "handstream", "chordjack", "jacks", "ln"];
const SKILLS = ["stream", "jumpstream", "handstream", "stamina", "jackspeed", "chordjack", "technical"] as const;
const DANS = ["Intro 2", "Reform 1", "Reform 3", "Reform 5", "Reform 7", "Reform 9", "Alpha", "Beta", "Gamma", "Delta", "Epsilon"];
const COLOURS: [number, number, number][] = [[255, 140, 90], [110, 190, 255], [190, 130, 255], [130, 230, 150]];

/** Etterna's rating, near enough: overall, then the seven skills. */
export function msdRow(map: Pick<MapRow, "sr" | "shares">, rate: number): number[] {
  const shares = map.shares ?? [40, 30, 10, 10, 10, 0];
  const most = Math.max(...shares);
  const overall = (4 + 4.2 * map.sr) * rate;
  const [stream, jump, hand, chord, jack] = shares.map((share) => overall * (0.7 + (0.3 * share) / most));
  return [overall, stream, jump, hand, overall * 0.96, jack, chord, (stream + hand) / 2].map((value) => Math.round(value * 100) / 100);
}
export const msdRates = (map: MapRow): number[][] => Array.from({ length: 14 }, (_, i) => msdRow(map, 0.7 + i / 10));
export function msdAt(map: MapRow, rate: number): Msd {
  const [overall, ...skills] = msdRow(map, rate);
  return { overall, ...(Object.fromEntries(SKILLS.map((skill, i) => [skill, skills[i]])) as Record<(typeof SKILLS)[number], number>) };
}

export function danAt(map: MapRow, rate: number): DanRating {
  const height = Math.max(0, map.sr * rate * 1.35 - 1);
  const third = ["low", "mid", "high"][Math.floor((height % 1) * 3)];
  return { rc: `${DANS[Math.min(DANS.length - 1, Math.floor(height))]} ${third}`, by: "sunny", sunny: map.sr * rate };
}

/** When something comes: on the beat, on halves or on quarters, more of it the harder it is, with calmer and
 * busier stretches. */
function rhythm(map: MapRow, random: Chance): number[] {
  const quarter = 15_000 / map.bpm;
  const times: number[] = [];
  const last = Math.floor(map.length / quarter) - 8;
  for (let i = 16; i < last; i++) {
    const busy = 0.55 + 0.45 * Math.sin(i / 37) + (Math.floor(i / 64) % 4 === 2 ? 0.35 : 0);
    const odds = i % 4 === 0 ? 0.95 : i % 2 === 0 ? map.sr * 0.2 * busy : (map.sr - 2) * 0.17 * busy;
    // a rest now and then
    if (i % 256 > 244) continue;
    if (random() < odds) times.push(Math.round(i * quarter));
  }
  return times;
}

function mania(map: MapRow, times: number[], random: Chance): number[] {
  const free = Array.from({ length: map.cs }, () => 0);
  const quarter = 15_000 / map.bpm;
  let before = new Set<number>();
  return times.flatMap((time) => {
    const wanted = 1 + (random() < map.sr * 0.07 ? 1 : 0) + (random() < map.sr * 0.03 ? 1 : 0);
    const lanes = free.map((_, lane) => lane).filter((lane) => free[lane] <= time);
    const fresh = lanes.filter((lane) => !before.has(lane));
    const row = [...(fresh.length ? fresh : lanes)].sort(() => random() - 0.5).slice(0, wanted);
    before = new Set(row);
    return row.sort().flatMap((lane) => {
      const held = random() < 0.12 ? Math.round(quarter * random.between(3, 8)) : 0;
      free[lane] = time + held + (held ? quarter * 1.5 : 0);
      return [time, lane, held];
    });
  });
}

function osu(map: MapRow, times: number[], random: Chance): OsuChartData {
  const beat = 60_000 / map.bpm;
  const preempt = map.ar > 5 ? 1200 - 150 * (map.ar - 5) : 1200 + 120 * (5 - map.ar);
  const objects: number[] = [];
  const sliders: OsuSliderData[] = [];
  const frames: number[] = [0, 256, 192, 0];
  let [x, y, way, number, colour, free, hand] = [256, 192, 0, 0, -1, 0, 1];
  for (const time of times) {
    if (time < free) continue;
    const first = !number || number >= 8;
    if (first) {
      number = 0;
      colour++;
    }
    number++;
    const far = Math.min(190, 45 + (time - free) * 0.28 + map.sr * 6);
    do way += random() * 2 - 0.7;
    while (Math.abs(x + Math.cos(way) * far - 256) > 215 || Math.abs(y + Math.sin(way) * far - 192) > 155);
    x += Math.cos(way) * far;
    y += Math.sin(way) * far;
    hand = 3 - hand;
    // out of the way of the one before, then on it
    frames.push(time - 1, x, y, 0, time, x, y, hand);
    if (random() < 0.28) {
      const spans = random() < 0.25 ? 2 : 1;
      const turn = (random() - 0.5) * 2.4;
      const path = [x, y];
      const length = 40 + random() * 70;
      let along = Math.atan2(192 - y, 256 - x);
      for (let i = 1; i <= 16; i++) {
        along += turn / 16;
        path.push(path[path.length - 2] + (Math.cos(along) * length) / 8, path[path.length - 1] + (Math.sin(along) * length) / 8);
      }
      const end = time + beat * 0.5 * spans;
      objects.push(time, 1, end, x, y, colour % 4, number, first ? 1 : 0, sliders.length, 0);
      sliders.push({ path, spans, spanDuration: beat / 2, ticks: [] });
      for (let i = 1; i <= 16; i++) {
        const part = (i / 16) * spans;
        const point = Math.round((part > 1 ? 2 - part : part) * 16) * 2;
        frames.push(time + ((end - time) * i) / 16, path[point], path[point + 1], i === 16 ? 0 : hand);
      }
      [x, y] = frames.slice(-3, -1);
      free = end;
    } else {
      objects.push(time, 0, time, x, y, colour % 4, number, first ? 1 : 0, 0, 0);
      frames.push(time + Math.min(60, beat / 8), x, y, 0);
      free = time;
    }
  }
  return { scale: (1 - 0.7 * ((map.cs - 5) / 5)) / 2, preempt, fadeIn: Math.min(400, preempt * 0.66), objects, sliders, frames, colours: COLOURS };
}

function taiko(map: MapRow, times: number[], random: Chance): TaikoChartData {
  const beat = 60_000 / map.bpm;
  let left = true;
  const objects: number[] = [];
  const presses: number[] = [];
  times.forEach((time, i) => {
    const rim = random() < 0.4;
    const strong = random() < 0.08;
    left = !left;
    objects.push(time, rim ? 1 : 0, time, strong ? 1 : 0, 0);
    presses.push(time, (strong ? 3 : left ? 1 : 2) << (rim ? 2 : 0), i);
  });
  const bars = Array.from({ length: Math.floor(map.length / beat / 4) }, (_, i) => [i * beat * 4, i % 4 ? 0 : 1]).flat();
  return { objects, ticks: [], spacing: [], scroll: [0, 1.7], bars, presses };
}

function fruit(map: MapRow, times: number[], random: Chance): CatchChartData {
  const objects: number[] = [];
  const frames: number[] = [0, 256, 0];
  let x = 256;
  times.forEach((time, i) => {
    const gap = (times[i + 1] ?? time + 500) - time;
    const next = Math.max(20, Math.min(492, x + (random() * 2 - 1) * Math.min(300, gap * 0.9)));
    const hyper = Math.abs(next - x) > gap * 0.8;
    objects.push(time, 0, x, (hyper ? 1 : 0) | (i % 8 === 7 ? 2 : 0), i, 0);
    frames.push(time, x, hyper ? 1 : 0);
    // a stream of drops between far ones
    if (gap > 280 && random() < 0.4)
      for (let drop = 1; drop < 4; drop++) objects.push(time + (gap * drop) / 4, drop === 2 ? 1 : 2, x + ((next - x) * drop) / 4, 0, i, 0);
    x = next;
  });
  return { scale: (1 - 0.7 * ((map.cs - 5) / 5)) / 2, preempt: map.ar > 5 ? 1200 - 150 * (map.ar - 5) : 1200 + 120 * (5 - map.ar), objects, frames, colours: COLOURS };
}

function analyse(map: MapRow, notes: number[]): ChartAnalysis {
  const start = notes[0];
  const end = Math.max(...notes.filter((_, i) => i % 3 === 0).slice(-20)) + notes.at(-1)!;
  const density = Array.from({ length: Math.ceil((end - start) / 1000) + 1 }, () => 0);
  const rows = new Map<number, number>();
  const lanes = Array.from({ length: map.mode === 3 ? map.cs : 0 }, () => 0);
  for (let i = 0; i < notes.length; i += 3) {
    density[Math.floor((notes[i] - start) / 1000)]++;
    rows.set(notes[i], (rows.get(notes[i]) ?? 0) + 1);
    if (lanes.length) lanes[notes[i + 1]]++;
  }
  const chords: ChartAnalysis["chords"] = [0, 0, 0, 0];
  for (const size of rows.values()) chords[Math.min(4, size) - 1]++;
  const count = notes.length / 3;
  const holds = notes.filter((length, i) => i % 3 === 2 && length > 0).length;
  const shares = map.shares ?? [];
  return {
    start, end, drain: end - start, notes: count - holds, holds,
    npsAvg: (count / (end - start)) * 1000, npsPeak: Math.max(...density), density, longestBurst: 60, lanes, chords,
    jackRatio: 0.05, lnTime: holds / count,
    patterns: shares.map((share, i) => ({ pattern: PATTERNS[i], share })).filter(({ share }) => share > 0).sort((a, b) => b.share - a.share),
    tags: (map.patterns ?? "").split(" ").filter(Boolean),
    windows: density.map((notesThen, i) => (notesThen < 2 || !shares.length ? null : PATTERNS[chance(map.set * 100 + Math.floor(i / 6)).between(0, 5)])),
  };
}

export function chartOf(map: MapRow, index: number): ChartData {
  const random = chance(index);
  const times = rhythm(map, random);
  const beat = 60_000 / map.bpm;
  const kiai = [64, 192].map((from) => [from * beat, (from + 32) * beat]).filter(([, to]) => to < map.length).flat();
  const chart = { mode: map.mode, keys: map.mode === 3 ? map.cs : 0, beats: [0, beat, 4], breaks: [], kiai, stars: [] as number[] };
  const flat = (all: number[], size: number, note: (at: number) => number[]): number[] => all.flatMap((_, i) => (i % size ? [] : note(i)));
  let notes: number[];
  let own: Partial<ChartData> = {};
  if (map.mode === 0) {
    const played = osu(map, times, random);
    notes = flat(played.objects, 10, (i) => [played.objects[i], played.objects[i + 3], played.objects[i + 2] - played.objects[i]]);
    own = { osu: played };
  } else if (map.mode === 1) {
    const played = taiko(map, times, random);
    notes = flat(played.objects, 5, (i) => [played.objects[i], 256, 0]);
    own = { taiko: played };
  } else if (map.mode === 2) {
    const played = fruit(map, times, random);
    notes = times.flatMap((time) => [time, 256, 0]);
    own = { catch: played };
  } else {
    notes = mania(map, times, random);
    chart.stars = Array.from({ length: 31 }, (_, i) => Math.round(map.sr * (0.5 + i * 0.05) ** 0.85 * 100) / 100);
    own = {
      dan: danAt(map, 1),
      msd: msdAt(map, 1),
      report: {
        category: map.category ?? "Stream", mode: "RC", lnRatio: 0.1, svAmount: 0,
        clusters: [
          { pattern: "Chordstream", specific: [["Jumpstream", 0.7], ["Handstream", 0.3]], bpm: map.bpm, mixed: false, amount: map.length * 0.6 },
          { pattern: "Stream", specific: [["Roll", 0.5]], bpm: map.bpm, mixed: true, amount: map.length * 0.3 },
        ],
      },
    };
  }
  return { ...chart, notes, analysis: analyse(map, notes), ...own };
}

/** Each note with a sound, and a clap on every other beat. */
export function soundsOf(chart: ChartData): ChartSounds {
  const beat = chart.beats[1];
  const times = [...new Set(chart.notes.filter((_, i) => i % 3 === 0))].sort((a, b) => a - b);
  const claps = (time: number): boolean => Math.round(time / beat) % 2 === 1 && Math.abs(time / beat - Math.round(time / beat)) < 0.05;
  return { samples: [{ skin: "normal-hitnormal" }, { skin: "soft-hitclap" }], events: times.flatMap((time) => [time, 0, 70, ...(claps(time) ? [time, 1, 80] : [])]) };
}

/** Someone who plays it well, but not perfectly. */
export function replayOf(chart: ChartData, seed: number): number[] {
  const random = chance(seed);
  const late = (): number => Math.round((random() + random() + random() - 1.5) * 34);
  if (chart.osu) return chart.osu.frames.map((value, i) => (i % 4 === 1 || i % 4 === 2 ? value + (random() - 0.5) * 9 : value));
  if (chart.catch) return triples(chart.catch.frames).flatMap(([time, x, dash]) => [time, x + (random() - 0.5) * 20, 0, dash]);
  const edges: [number, number, boolean][] = [];
  if (chart.taiko)
    for (const [time, keys] of triples(chart.taiko.presses)) {
      const at = time + late();
      edges.push([at, keys, true], [at + 45, keys, false]);
    }
  else
    for (const [time, lane, length] of triples(chart.notes)) {
      if (random() < 0.012) continue;
      const at = time + late();
      edges.push([at, 1 << lane, true], [at + (length ? length + late() : 55), 1 << lane, false]);
    }
  let held = 0;
  return edges.sort((a, b) => a[0] - b[0]).flatMap(([time, keys, down]) => {
    held = down ? held | keys : held & ~keys;
    return chart.taiko ? [time, 0, 0, held] : [time, held, 0, 0];
  });
}

const triples = (flat: number[]): [number, number, number][] => flat.flatMap((_, i) => (i % 3 ? [] : [flat.slice(i, i + 3) as [number, number, number]]));
