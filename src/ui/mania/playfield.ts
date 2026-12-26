/* playfield.ts: the osu!mania playfield. It knows where everything is at any time of the song, going by
 * osu!lazer's sizes, speeds and timing (MIT, ppy Pty Ltd); the skin draws it. */
import type { Mod } from "../../lib/mods";
import type { ManiaReplay } from "../../lib/replay";
import { firstAfter, firstFrom } from "../../lib/sorted";
import type { ChartData } from "../../lib/types";
import { breakPeriods, Combo, drawBandLight, FlashlightSize, type FlashlightSpec, inPeriod } from "../flashlight";
import { BLACK, layer, withAlpha } from "../paint";
import { fitCanvas } from "../playfield";
import { clamp, share } from "../tween";
import { isHold, ManiaChart, type Note } from "./chart";
import { between, type HoldLight, type ManiaSkin, type Scene, slab, STAGE_HEIGHT } from "./skin";

/** the scroll speed is meant for a line this far up; skins with another one get the same speed */
const USUAL_LINE = 78 * 1.6;
/** at least this much of the canvas is left beside the stage */
const BESIDE = 8;
/** what's above the canvas is seen this much earlier, for its glow; what was missed is drawn until it's this
 * far below */
const GLOW = 15;
const BEYOND = 60;

/** how long things show after they happened, song ms */
const BURST_SHOWS = 400;
const VERDICT_SHOWS = 1800;
const LIGHT_GOES = 120;
const BAR_GOES = 150;

/** Hidden and Fade In: how much of the stage is covered, and more with each combo; then it gets clear over
 * this much of a column */
const COVER = { least: 160, most: 400, each: 0.5, clears: 0.25 };
type Cover = "below" | "above";

/** Flashlight: how far the light reaches from the middle, whatever the combo */
const LIGHT: FlashlightSpec = { size: 50, breakScale: 2.5 };
const LIGHT_SOFT = 1.1;

/** Where a time is at one speed. */
type Heights = (time: number) => number;

export class ManiaPlayfield {
  readonly chart: ManiaChart;
  private cover: Cover | null = null;
  private light: FlashlightSize | null = null;
  private perfect?: Combo;
  private rests?: ReturnType<typeof breakPeriods>;
  /** the notes by themselves, to take away what's covered */
  private sheet?: HTMLCanvasElement;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    readonly data: ChartData,
    private skin: ManiaSkin,
  ) {
    this.chart = new ManiaChart(data);
  }

  setSkin(skin: ManiaSkin): void {
    this.skin = skin;
  }

  /** Shows a replay, or autoplay. */
  setPlay(replay: ManiaReplay | null): void {
    this.chart.playedBy(replay);
  }

  setMods(mods: readonly Mod[]): void {
    this.cover = mods.includes("HD") ? "below" : mods.includes("FI") ? "above" : null;
    if (!mods.includes("FL")) this.light = null;
    else this.light ??= new FlashlightSize(LIGHT, this.combo(), this.breaks);
  }

  /** The combo of someone who misses nothing. */
  combo(): Combo {
    this.perfect ??= Combo.perfect(this.chart.beats);
    return this.perfect;
  }

  private get breaks(): ReturnType<typeof breakPeriods> {
    this.rests ??= breakPeriods(this.data, this.combo());
    return this.rests;
  }

  /** `span`: how long a note takes down the stage, song ms; `up`: it goes up instead. */
  draw(t: number, span: number, up: boolean, rate: number): void {
    const sheet = fitCanvas(this.canvas);
    if (!sheet) return;
    const { ctx, w, h, ratio } = sheet;
    const { skin, chart } = this;
    const { stage } = skin;
    // a canvas that's too narrow gets a smaller stage
    const scale = Math.min(h / STAGE_HEIGHT, w / (stage.width + BESIDE));
    const bottom = stage.hit + stage.margin;
    const scene: Scene = { ctx, t, rate, chart, stage, up, bottom, top: bottom - h / scale };
    const takes = (span * (STAGE_HEIGHT - stage.hit)) / (STAGE_HEIGHT - USUAL_LINE);
    const length = -scene.top - stage.margin;
    const heights: Heights = (time) => ((t - time) / takes) * length;
    ctx.translate(w / 2, up ? bottom * scale : h - bottom * scale);
    ctx.scale(scale, up ? -scale : scale);

    layer(ctx, {}, () => skin.back(scene));
    this.bars(scene, heights);
    if (skin.target) layer(ctx, {}, () => skin.target!(scene));
    if (this.cover && !inPeriod(this.breaks, t)) this.covered(scene, length, (on) => this.notes(on, heights, takes, length));
    else this.notes(scene, heights, takes, length);
    layer(ctx, {}, () => skin.front(scene));
    this.verdict(scene);
    layer(ctx, { add: true }, () => this.lights(scene));

    if (this.light) drawBandLight(ctx, this.canvas.width, this.canvas.height, this.canvas.height / 2, this.light.at(t) * ratio * scale, LIGHT_SOFT);
  }

  private bars(scene: Scene, heights: Heights): void {
    const { t, ctx, top } = scene;
    const { barTimes, bars } = this.chart;
    for (let i = firstFrom(barTimes, t - BAR_GOES); i < bars.length; i++) {
      const y = heights(barTimes[i]);
      if (y < top - GLOW) return;
      // a note's lower edge is on its time, and a line's middle is just above it
      layer(ctx, { y: y - 0.5, alpha: 1 - share(t - barTimes[i], BAR_GOES) }, () => this.skin.bar(scene, bars[i].major));
    }
  }

  private notes(scene: Scene, heights: Heights, takes: number, length: number): void {
    const { t, top, bottom } = scene;
    const { times, notes, longest } = this.chart;
    // what was missed goes on past the line
    const past = Math.max(longest, ((bottom + BEYOND) / Math.max(1, length)) * takes);
    const seen = notes.slice(firstFrom(times, t - past), firstAfter(times, t + ((GLOW - top) / Math.max(1, length)) * takes));
    // what comes first is on top
    for (const note of seen.reverse()) if (t < note.goneAt) this.note(scene, heights, takes, note);
  }

  private note(scene: Scene, heights: Heights, takes: number, note: Note): void {
    const { t, ctx, stage } = scene;
    const { column, time, end } = note;
    const place = stage.columns[column];
    if (!place) return;
    const y = heights(time);
    const look = { column, width: place.width, seen: t - time + takes };
    if (!isHold(note)) {
      layer(ctx, { x: place.x, y }, () => this.skin.note(scene, look));
      return;
    }
    const held = isHeld(note, t);
    // its head waits at the line
    const head = held ? 0 : y;
    layer(ctx, { x: place.x, y: head }, () => this.skin.hold(scene, { ...look, since: t - time, time, held, from: head - y, to: head - heights(end) }));
  }

  /** Draws notes and takes away what a mod hides. */
  private covered(scene: Scene, length: number, draw: (scene: Scene) => void): void {
    const { ctx, stage, top, bottom, t } = scene;
    const { width, height } = this.canvas;
    this.sheet ??= document.createElement("canvas");
    if (this.sheet.width !== width || this.sheet.height !== height) Object.assign(this.sheet, { width, height });
    const on = this.sheet.getContext("2d")!;
    on.resetTransform();
    on.clearRect(0, 0, width, height);
    on.setTransform(ctx.getTransform());
    draw({ ...scene, ctx: on });

    const covers = (clamp(COVER.least + this.chart.combo.at(t) * COVER.each, 0, COVER.most) / (STAGE_HEIGHT - stage.hit)) * length;
    const clears = COVER.clears * length;
    const clear = withAlpha(BLACK, 0);
    layer(on, {}, () => {
      on.globalCompositeOperation = "destination-out";
      for (const { x, width: across } of stage.columns) {
        layer(on, { x }, () => {
          if (this.cover === "below") {
            slab(on, across, -covers, bottom, "#000");
            slab(on, across, -covers - clears, -covers, between(on, -covers - clears, -covers, clear, BLACK));
          } else {
            const edge = -length + covers;
            slab(on, across, top, edge, "#000");
            slab(on, across, edge, edge + clears, between(on, edge, edge + clears, BLACK, clear));
          }
        });
      }
    });
    ctx.save();
    ctx.resetTransform();
    ctx.drawImage(this.sheet, 0, 0);
    ctx.restore();
  }

  private verdict(scene: Scene): void {
    const { t, ctx } = scene;
    const last = this.chart.verdict(t);
    if (!last || !this.skin.verdict || t - last.time >= VERDICT_SHOWS) return;
    layer(ctx, {}, () => this.skin.verdict!(scene, { result: last.result, since: t - last.time, seed: last.time }));
  }

  private lights(scene: Scene): void {
    const { t, ctx, stage } = scene;
    for (const [column, { x, width }] of stage.columns.entries()) {
      const hits = this.chart.hits[column];
      const recent = hits.subarray(firstAfter(hits, t - BURST_SHOWS), firstAfter(hits, t));
      const light = this.skin.holdLight && this.holdLight(column, t);
      layer(ctx, { x }, () => {
        for (const at of recent) layer(ctx, {}, () => this.skin.burst(scene, { column, width, since: t - at, seed: at }));
        if (light) layer(ctx, {}, () => this.skin.holdLight!(scene, light));
      });
    }
  }

  private holdLight(column: number, t: number): HoldLight | null {
    const { notes, times, longest } = this.chart;
    const last = notes.slice(firstFrom(times, t - longest - LIGHT_GOES), firstAfter(times, t)).findLast((note) => note.column === column && isHold(note));
    if (!last) return null;
    const since = t - last.time;
    if (isHeld(last, t)) return { column, since, lasted: since };
    const over = t - Math.min(last.end, last.goneAt);
    return last.goneAt < Infinity && over >= 0 && over < LIGHT_GOES ? { column, since, over, lasted: since - over } : null;
  }
}

const isHeld = ({ held }: Note, t: number): boolean => held.some(([from, to]) => from <= t && t < to);
