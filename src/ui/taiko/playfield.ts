/* playfield.ts: the osu!taiko playfield. It knows where everything is at any time of the song, going by
 * osu!lazer's sizes, speeds and timing (MIT, ppy Pty Ltd); the skin draws it. */
import type { Mod } from "../../lib/mods";
import { firstAfter, firstFrom } from "../../lib/sorted";
import type { TaikoReplay } from "../../lib/taiko-replay";
import type { ChartData } from "../../lib/types";
import { breakPeriods, Combo, comboScale, drawCircleLight, FlashlightSize, type FlashlightSpec } from "../flashlight";
import { layer } from "../paint";
import { fitCanvas } from "../playfield";
import { clamp, ease, share, tween } from "../tween";
import { DRUM, MIDDLE, NOTE, type Note, type Roll, STRIP, STRONG, type Swell, TaikoChart, type TaikoObject, TARGET } from "./chart";
import type { HitLook, Scene, TaikoSkin } from "./skin";

/** how high osu!lazer's and osu!stable's screens are */
const LAZER = 768;
const STABLE = 480;
/** the strip's top on stable's */
const TOP = 135;
/** the strip is this much of the screen; other shapes of canvas get another size, up to a third */
const SHAPES = { narrow: 5 / 4, wide: 16 / 9 };
const LARGEST = 1 / 3;
/** notes come this much faster than their beatmap says */
const FASTER = 1.4;

/** how long after a note was hit there's still something of it, ms */
const HIT_SHOWS = 1200;
/** a press can be this much later than its note, ms */
const LATE = 200;

/** a note that's hit goes up, then falls down twice as long, ms */
const UP = { ms: 300, height: 200 };
const FALL = { ms: 600, height: 600 };
const FLIES = 800;
/** how long things take to go, ms */
const GOES = 100;
const BAR_GOES = 150;
const TICK_GOES = 200;
const SWELL_GOES = { cleared: 660, missed: 300 };
/** a swell comes above the drum this long before it begins */
const SWELL_RISES = 100;

/** a roll gets this much hotter with each tick */
const HEAT = 1 / 5;

/** Hidden: gone after this much of the way */
const HIDES = 0.375;

/** Flashlight: the light and where its middle is, from the canvas's top left */
const LIGHT: FlashlightSpec = { size: 200, breakScale: 2.5, comboScale, speed: 1.875 / 1000 };
const LIGHT_AT = 208 * 1.6;
const LIGHT_SOFT = 1.4;

/** Real ms since something, if it has happened. */
const since = ({ t, rate }: Scene, at: number): number | undefined => (at <= t ? (t - at) / rate : undefined);
const sizeOf = (strong: boolean): number => STRIP * NOTE * (strong ? STRONG : 1);

/** How things scroll at one size of the canvas. */
interface Way {
  /** how long the usual pace takes from the right edge to the target, ms */
  takes: number;
  /** how long that way is */
  length: number;
}

export class TaikoPlayfield {
  readonly chart: TaikoChart;
  private hidden = false;
  private light: FlashlightSize | null = null;
  private perfect?: Combo;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    readonly data: ChartData,
    private skin: TaikoSkin,
  ) {
    this.chart = new TaikoChart(data);
  }

  setSkin(skin: TaikoSkin): void {
    this.skin = skin;
  }

  /** Shows a replay, or autoplay. */
  setPlay(replay: TaikoReplay | null): void {
    this.chart.playedBy(replay);
  }

  setMods(mods: readonly Mod[]): void {
    this.hidden = mods.includes("HD");
    if (!mods.includes("FL")) this.light = null;
    else this.light ??= new FlashlightSize(LIGHT, this.combo(), breakPeriods(this.data, this.combo()));
  }

  /** The combo of someone who misses nothing. */
  combo(): Combo {
    this.perfect ??= Combo.perfect(this.chart.notes.map(({ time }) => time));
    return this.perfect;
  }

  draw(t: number, rate: number): void {
    const sheet = fitCanvas(this.canvas);
    if (!sheet) return;
    const { ctx, w, h, ratio } = sheet;
    const { skin, chart } = this;
    const shape = clamp(w / h, SHAPES.narrow, SHAPES.wide);
    const scale = Math.min((STRIP / LAZER) * (w / h / shape), LARGEST) * (h / STRIP);
    const above = (h * TOP) / STABLE / scale;
    const width = w / scale;
    const way: Way = { takes: ((shape * STABLE - 160) * 10) / FASTER, length: Math.max(1, width - TARGET) };
    const scene: Scene = { ctx, t, rate, chart, width, above, high: h / scale };
    ctx.scale(scale, scale);
    ctx.translate(0, above);

    const atTarget = (draw: () => void): void => layer(ctx, { x: TARGET, y: MIDDLE }, draw);
    const hits = this.hits(scene);
    layer(ctx, {}, () => skin.stage(scene));
    if (skin.glow) atTarget(() => skin.glow!(scene));
    for (const hit of hits) atTarget(() => skin.burst(scene, hit));
    atTarget(() => skin.target(scene));
    this.bars(scene, way);

    const from = firstFrom(chart.times, t - Math.max(chart.longest, FLIES) - UP.ms - FALL.ms);
    // a little more, as a note is seen before its middle is
    const to = firstAfter(chart.times, t + (way.takes / chart.slowest) * (1 + STRIP / way.length));
    const objects = chart.objects.slice(from, to);
    ctx.save();
    ctx.beginPath();
    ctx.rect(DRUM, -above, width - DRUM, scene.high);
    ctx.clip();
    // what's hit first is on top
    for (const object of objects.toReversed()) this.scrolling(scene, way, object);
    ctx.restore();
    if (skin.verdict) for (const hit of hits) atTarget(() => skin.verdict!(scene, hit));
    for (const object of objects) this.flying(scene, way, object);
    for (const object of objects) if (object.kind === "roll") this.hitTicks(scene, way, object);

    const pixels = ratio * scale;
    if (this.light) drawCircleLight(ctx, this.canvas.width, this.canvas.height, LIGHT_AT * pixels, LIGHT_AT * pixels, this.light.at(t) * pixels, LIGHT_SOFT);
  }

  /** The notes that were hit or missed just now, the latest last. */
  private hits(scene: Scene): HitLook[] {
    const { times, objects } = this.chart;
    const { t } = scene;
    return objects
      .slice(firstFrom(times, t - HIT_SHOWS - LATE), firstAfter(times, t + LATE))
      .filter((object): object is Note => object.kind === "note")
      .map((note) => ({ note, at: Math.min(note.hitAt, note.missedAt) }))
      .filter(({ at }) => at <= t && t - at < HIT_SHOWS)
      .sort((a, b) => a.at - b.at)
      .map(({ note, at }) => ({ result: note.result, since: since(scene, at)!, rim: note.rim, kiai: note.kiai, both: since(scene, note.bothAt), seed: at + note.id }));
  }

  // ── where things are ─────────────────────────────────────────────────────

  private distance(way: Way, ms: number, pace: number): number {
    return (ms / way.takes) * pace * way.length;
  }

  private place(way: Way, ms: number, pace: number): number {
    return TARGET + this.distance(way, ms, pace);
  }

  /** How much of something Hidden leaves. */
  private seen(way: Way, t: number, time: number, pace: number): number {
    if (!this.hidden) return 1;
    const takes = way.takes / pace;
    return 1 - share(t - time + takes, takes * HIDES);
  }

  private bars(scene: Scene, way: Way): void {
    const { barTimes, bars, slowest } = this.chart;
    const { t, ctx, width } = scene;
    const to = firstAfter(barTimes, t + (way.takes * 1.2) / slowest);
    for (let i = firstFrom(barTimes, t - BAR_GOES); i < to; i++) {
      const x = this.place(way, barTimes[i] - t, bars[i].pace);
      if (x <= width + 20) layer(ctx, { x, alpha: 1 - share(t - barTimes[i], BAR_GOES) }, () => this.skin.bar(scene, bars[i].major));
    }
  }

  /** What's still on its way to the target, or went past it. */
  private scrolling(scene: Scene, way: Way, object: TaikoObject): void {
    const { ctx, t, width } = scene;
    if (object.kind === "swell") {
      if (t < object.time - SWELL_RISES) this.swell(scene, way, object);
      return;
    }
    const x = this.place(way, object.time - t, object.pace);
    if (x > width + STRIP) return;
    if (object.kind === "roll") {
      layer(ctx, { x, y: MIDDLE, alpha: 1 - share(t - object.end, GOES) }, () => this.roll(scene, way, object));
    } else if (t < object.hitAt && x <= width + sizeOf(object.strong) / 2) {
      const alpha = this.seen(way, t, object.time, object.pace) * (1 - share(t - object.missedAt, GOES));
      layer(ctx, { x, y: MIDDLE, alpha }, () => this.skin.note(scene, { ...object, size: sizeOf(object.strong), hit: undefined }));
    }
  }

  private flying(scene: Scene, way: Way, object: TaikoObject): void {
    const { t } = scene;
    if (object.kind === "swell" && t >= object.time - SWELL_RISES) this.swell(scene, way, object);
    // what Hidden took away doesn't come back
    if (object.kind !== "note" || t < object.hitAt || this.seen(way, t, object.time, object.pace) <= 0) return;
    const x = this.place(way, object.time - t, object.pace);
    this.fly(scene, x, object.hitAt, (hit) => this.skin.note(scene, { ...object, size: sizeOf(object.strong), hit }));
  }

  /** Up and down again it goes, smaller and fainter. */
  private fly(scene: Scene, x: number, hitAt: number, draw: (hit: number) => void): void {
    const hit = since(scene, hitAt)!;
    const y = hit < UP.ms ? tween(hit, 0, -UP.height, UP.ms, ease.out) : tween(hit - UP.ms, -UP.height, FALL.height - UP.height, FALL.ms, ease.in);
    layer(scene.ctx, { x, y: MIDDLE + y, scale: tween(hit, 1, 0.8, FALL.ms, ease.out), alpha: 1 - share(scene.t - hitAt, FLIES) }, () => draw(hit));
  }

  private roll(scene: Scene, way: Way, roll: Roll): void {
    const { ctx, t } = scene;
    const size = sizeOf(roll.strong);
    this.skin.roll(scene, { ...roll, size, length: this.distance(way, roll.end - roll.time, roll.pace), heat: heat(roll, t) });
    for (const [i, tick] of [...roll.ticks.entries()].reverse()) {
      const hit = since(scene, tick.hitAt);
      if (hit !== undefined && hit >= TICK_GOES) continue;
      layer(ctx, { x: this.distance(way, tick.time - roll.time, roll.pace), alpha: this.seen(way, t, tick.time, tick.pace) }, () =>
        this.skin.tick(scene, { size: size * NOTE * (roll.strong ? STRONG : 1), first: !i, hit }),
      );
    }
  }

  /** Each tick that's hit lets a small note fly, in the colour it was hit with. */
  private hitTicks(scene: Scene, way: Way, { ticks, strong }: Roll): void {
    const { t } = scene;
    for (const { time, pace, hitAt, rim } of ticks) {
      if (hitAt > t || t - hitAt >= FLIES) continue;
      this.fly(scene, this.place(way, time - t, pace), hitAt, (hit) => this.skin.note(scene, { size: sizeOf(strong), rim, strong, kiai: false, time: t, hit }));
    }
  }

  /** It stops at the target and waits there. */
  private swell(scene: Scene, way: Way, swell: Swell): void {
    const { ctx, t, width, rate } = scene;
    const over = since(scene, swell.overAt);
    if (t - swell.overAt >= SWELL_GOES[swell.cleared ? "cleared" : "missed"]) return;
    const x = Math.max(TARGET, this.place(way, swell.time - t, swell.pace));
    if (x > width + sizeOf(false) / 2) return;
    const hits = swell.presses.filter((at) => at <= t).map((at) => (t - at) / rate);
    layer(ctx, { x, y: MIDDLE }, () =>
      this.skin.swell(scene, { ...swell, size: sizeOf(false), hits, begun: (t - swell.time) / rate, lasts: swell.end - swell.time, over }),
    );
  }
}

/** Ticks that are hit heat a roll up, ones that aren't cool it down. */
function heat({ ticks }: Roll, t: number): number {
  let [was, now, at] = [0, 0, -Infinity];
  for (const { hitAt, missedAt } of ticks) {
    const judgedAt = Math.min(hitAt, missedAt);
    if (judgedAt > t) continue;
    const next = clamp(now + (hitAt < Infinity ? 1 : -1), 0, 1 / HEAT);
    if (next !== now) [was, now, at] = [now, next, judgedAt];
  }
  return tween(t - at, was, now, GOES) * HEAT;
}
