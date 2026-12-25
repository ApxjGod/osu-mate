/* replay-stats.ts — several of your replays put together: where on the circle the cursor sat when
 * you hit, whether you hit early or late, and what the misses had in common. */
import { api } from "./api";
import { chartMods, type Mod } from "./mods";
import { MISS, type Judgement } from "./replay";
import { judge, timing } from "./score-review";
import type { ChartData, LivePlay, MapRow } from "./types";

/** osu!: a circle's radius at scale 1, osu!pixels */
const RADIUS = 64;
export const CELLS = 21;

export interface ReplayStats {
  /** replays that could be judged */
  plays: number;
  hits: number;
  /** osu!: hits by where the cursor was, CELLS × CELLS over the circle (row by row) */
  aim: number[] | null;
  /** the mean of it, in radii: right and down are positive */
  aimX: number;
  aimY: number;
  /** each play's mean error, real ms, newest first */
  offsets: number[];
  ur: number;
}

/** The cursor at a time, straight between two frames ([time, x, y, buttons] each). */
export function cursorAt(frames: readonly number[], time: number): [number, number] | null {
  let lo = 0;
  let hi = frames.length / 4 - 1;
  if (hi < 1 || time < frames[0] || time > frames[hi * 4]) return null;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (frames[mid * 4] <= time) lo = mid;
    else hi = mid;
  }
  const [a, b] = [lo * 4, hi * 4];
  const w = frames[b] > frames[a] ? (time - frames[a]) / (frames[b] - frames[a]) : 0;
  return [frames[a + 1] + (frames[b + 1] - frames[a + 1]) * w, frames[a + 2] + (frames[b + 2] - frames[a + 2]) * w];
}

/** One replay's hits against the circles they were on: x and y in radii. */
export function aimOf(d: ChartData, frames: readonly number[], js: readonly Judgement[]): [number, number][] {
  const o = d.osu;
  if (!o) return [];
  const r = RADIUS * o.scale;
  const out: [number, number][] = [];
  for (const j of js) {
    const at = j.obj * 10;
    // circles and slider heads
    if (j.result === MISS || j.tail || !Number.isFinite(j.offset) || o.objects[at + 1] === 2 || at + 4 >= o.objects.length) continue;
    const c = cursorAt(frames, j.time);
    if (!c) continue;
    const x = (c[0] - o.objects[at + 3]) / r;
    const y = (c[1] - o.objects[at + 4]) / r;
    if (Math.hypot(x, y) <= 1.05) out.push([x, y]);
  }
  return out;
}

/** The last replays osu!mate has in a ruleset, judged one after the other. */
export async function replayStats(plays: readonly LivePlay[], mapOf: (id: string) => MapRow | undefined, onStep: (n: number, of: number) => void, max = 15): Promise<ReplayStats> {
  const take = plays.filter((p) => p.map && mapOf(p.map)).slice(0, max);
  const aim = new Array<number>(CELLS * CELLS).fill(0);
  const out: ReplayStats = { plays: 0, hits: 0, aim: null, aimX: 0, aimY: 0, offsets: [], ur: 0 };
  let urs = 0;
  for (const [i, p] of take.entries()) {
    onStep(i, take.length);
    const map = mapOf(p.map!)!;
    try {
      const mods = p.mods.filter((m): m is Mod => ["EZ", "HR", "MR"].includes(m));
      const [d, r] = await Promise.all([api.getChart(map.id, chartMods(mods, map.mode)), api.liveReplay(p.id)]);
      const judged = judge(d, map.od, p.mods, p.rate ?? 1, r.frames);
      if (!judged) continue;
      const js = judged.judgements as readonly Judgement[];
      const tm = timing(js, p.rate ?? 1);
      if (!tm) continue;
      out.plays++;
      out.offsets.push(tm.mean);
      urs += tm.ur;
      for (const [x, y] of aimOf(d, r.frames, js)) {
        out.hits++;
        out.aimX += x;
        out.aimY += y;
        const cell = (v: number) => Math.min(CELLS - 1, Math.max(0, Math.floor(((v + 1) / 2) * CELLS)));
        aim[cell(y) * CELLS + cell(x)]++;
      }
    } catch {
      // that replay (or its chart) is gone: the others still count
    }
  }
  if (out.plays) out.ur = urs / out.plays;
  if (out.hits) {
    out.aim = aim;
    out.aimX /= out.hits;
    out.aimY /= out.hits;
  }
  return out;
}

// ── misses ────────────────────────────────────────────────────────────────

export type MissKind = "stream" | "jump" | "slider" | "start" | "other";

/** What an osu! object asks for: where it sits after the one before it. */
export function kindAt(d: ChartData, time: number, rate = 1): MissKind {
  const o = d.osu?.objects;
  if (!o) return "other";
  let i = -1;
  let near = Infinity;
  for (let k = 0; k * 10 < o.length; k++) {
    const gap = Math.abs(o[k * 10] - time);
    if (gap < near) [near, i] = [gap, k];
    else if (o[k * 10] > time) break;
  }
  if (i <= 0) return i === 0 ? "start" : "other";
  const [a, b] = [(i - 1) * 10, i * 10];
  const dt = (o[b] - o[a]) / rate;
  const dist = Math.hypot(o[b + 3] - o[a + 3], o[b + 4] - o[a + 4]);
  if (dt > 1500) return "start";
  if (dt <= 125 && dist < 110) return "stream";
  if (dist >= 150 && dt <= 450) return "jump";
  return o[b + 1] === 1 ? "slider" : "other";
}

export interface MissReport {
  misses: number;
  tries: number;
  /** share of the misses by kind, the most common first (osu! only) */
  kinds: { kind: MissKind; share: number }[];
  /** misses per minute in each third of the map */
  thirds: number[];
  /** misses per minute before and after two minutes (null: too little after) */
  late: { before: number; after: number } | null;
}

export async function missReport(tries: readonly { md5: string; mode: number; missesAt: number[]; reached: number; firstObject: number | null; lastObject: number | null; rate: number }[], mapOf: (md5: string) => MapRow | undefined, max = 60): Promise<MissReport> {
  const use = tries.filter((a) => a.missesAt.length && a.lastObject !== null && mapOf(a.md5)).slice(0, max);
  const kinds = new Map<MissKind, number>();
  const missed = [0, 0, 0];
  const time = [0, 0, 0];
  let [b, bt, l, lt, all] = [0, 0, 0, 0, 0];
  const charts = new Map<string, ChartData | null>();
  for (const a of use) {
    const map = mapOf(a.md5)!;
    if (!charts.has(map.id)) charts.set(map.id, map.mode === 0 ? await api.getChart(map.id).catch(() => null) : null);
    const d = charts.get(map.id);
    const from = a.firstObject ?? 0;
    const third = Math.max(1, (a.lastObject! - from) / 3);
    for (let i = 0; i < 3; i++) time[i] += Math.min(third, Math.max(0, a.reached - from - third * i));
    const split = from + 120_000;
    bt += Math.min(a.reached, split) - from;
    lt += Math.max(0, a.reached - split);
    for (const m of a.missesAt) {
      all++;
      missed[Math.min(2, Math.max(0, Math.floor((m - from) / third)))]++;
      if (m < split) b++;
      else l++;
      if (d) {
        const k = kindAt(d, m, a.rate);
        kinds.set(k, (kinds.get(k) ?? 0) + 1);
      }
    }
  }
  const sum = [...kinds.values()].reduce((x, y) => x + y, 0) || 1;
  const perMin = (n: number, ms: number) => (ms > 0 ? n / (ms / 60_000) : 0);
  return {
    misses: all,
    tries: use.length,
    kinds: [...kinds].map(([kind, n]) => ({ kind, share: n / sum })).sort((x, y) => y.share - x.share),
    thirds: missed.map((n, i) => perMin(n, time[i])),
    late: lt >= 5 * 60_000 ? { before: perMin(b, bt), after: perMin(l, lt) } : null,
  };
}
