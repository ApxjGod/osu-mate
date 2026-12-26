/* playfield.ts: the osu!catch playfield. It knows where everything is at any time of the song, going by
 * osu!lazer's sizes and timing (MIT, ppy Pty Ltd); the skin draws it. */
import type { CatchReplay } from "../../lib/catch-replay";
import type { Mod } from "../../lib/mods";
import { firstAfter, firstFrom } from "../../lib/sorted";
import type { ChartData } from "../../lib/types";
import { breakPeriods, Combo, drawCircleLight, FlashlightSize, type FlashlightSpec } from "../flashlight";
import { blend, type Colour, fromBytes, layer, WHITE } from "../paint";
import { fitCanvas } from "../playfield";
import { ease, share, tween } from "../tween";
import { CatchChart, type CatchObject, counts, FALLS, FIELD, LINE, PLATE_AT, plateWidth, seedOf } from "./chart";
import type { CatchSkin, PieceLook, Scene } from "./skin";

/** the field is this much of the canvas, and at most this shape */
const FILLS = 0.8;
const SHAPE = 4 / 3;
/** its top is this much above the middle */
const ABOVE = 0.35;

/** what's caught is half as large on the plate */
const ON_PLATE = 0.5;
/** how long things take to go, ms */
const PLATE_GOES = 750;
const MISSED_GOES = 300;
const BURST_SHOWS = 1400;
/** a fruit's border goes over this long before it's caught, ms */
const BORDER = 500;

/** a dashing catcher leaves a picture of itself every so many ms */
const TRAIL = { every: 16, goes: 800, alpha: 0.4 };
const START_GOES = 1200;
/** nobody sees what's fainter than this */
const UNSEEN = 0.003;

/** Hidden: when things start to go and how long that takes, times what they fall */
const HIDES = { from: 0.6, takes: 0.16 };

const LIGHT: FlashlightSpec = {
  size: 203.125,
  breakScale: 1.538,
  comboScale: (combo) => (combo < 100 ? 1 : combo < 200 ? 0.885 : 0.77),
  speed: 1.154 / 1000,
};
const LIGHT_SOFT = 1.4;

const BANANAS: readonly Colour[] = [fromBytes([255, 240, 0]), fromBytes([255, 192, 0]), fromBytes([214, 221, 28])];

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

export class CatchPlayfield {
  readonly chart: CatchChart;
  private hidden = false;
  private light: FlashlightSize | null = null;
  private perfect?: Combo;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    readonly data: ChartData,
    private skin: CatchSkin,
  ) {
    this.chart = new CatchChart(data);
  }

  setSkin(skin: CatchSkin): void {
    this.skin = skin;
  }

  /** Shows a replay, or autoplay. */
  setPlay(replay: CatchReplay | null): void {
    this.chart.playedBy(replay);
  }

  setMods(mods: readonly Mod[]): void {
    this.hidden = mods.includes("HD");
    if (!mods.includes("FL")) this.light = null;
    else this.light ??= new FlashlightSize(LIGHT, this.combo(), breakPeriods(this.data, this.combo()));
  }

  /** The combo of someone who misses nothing. */
  combo(): Combo {
    this.perfect ??= Combo.perfect(this.chart.objects.filter(counts).map(({ time }) => time));
    return this.perfect;
  }

  private colour({ kind, bananaColour, from }: CatchObject): Colour {
    if (kind === "banana") return BANANAS[bananaColour];
    const own = this.chart.colours;
    return own.length ? fromBytes(own[(from + 1) % own.length]) : this.skin.colours[(from + 1) % this.skin.colours.length];
  }

  draw(t: number, _rate?: number): void {
    const sheet = fitCanvas(this.canvas);
    if (!sheet) return;
    const { ctx, w, h, ratio } = sheet;
    const { chart } = this;
    const high = h * Math.min(1, SHAPE / (w / h));
    const scale = Math.min((high * FILLS) / FIELD.height, (w * FILLS) / FIELD.width);
    const [left, top] = [(w - FIELD.width * scale) / 2, h / 2 - high * ABOVE];
    const scene: Scene = { ctx, t };
    layer(ctx, { x: left, y: top, scale }, () => {
      // Hidden also hides what was caught
      if (!this.hidden) this.caught(scene);
      this.falling(scene);
      this.catcher(scene);
    });
    if (!this.light) return;
    const [x, y] = [left + chart.catcher.at(t) * scale, top + LINE * scale];
    drawCircleLight(ctx, this.canvas.width, this.canvas.height, x * ratio, y * ratio, this.light.at(t) * scale * ratio, LIGHT_SOFT);
  }

  // ── what falls ───────────────────────────────────────────────────────────

  private falling(scene: Scene): void {
    const { chart } = this;
    const { t } = scene;
    // what comes first is on top
    for (let i = firstAfter(chart.times, t + chart.preempt) - 1; i >= 0 && t - chart.times[i] < MISSED_GOES; i--) {
      const object = chart.objects[i];
      const { time, caught, x } = object;
      if (caught && time <= t) continue;
      const hidden = this.hidden ? share(t - time + chart.preempt * HIDES.from, chart.preempt * HIDES.takes) : 0;
      const alpha = (1 - hidden) * (1 - ease.outQuint(share(t - time, MISSED_GOES)));
      this.piece(scene, object, t, x, LINE - ((time - t) / chart.preempt) * FALLS, 1, alpha);
    }
  }

  /** What was caught: flying off the plate, and still on it. */
  private caught(scene: Scene): void {
    const { catcher, objects, times, catcherScale } = this.chart;
    const { t } = scene;
    const caught = objects.slice(0, firstAfter(times, t));
    const emptied = caught.findLastIndex(({ last }) => last) + 1;
    const plate = LINE + PLATE_AT * catcherScale;
    const draw = (object: CatchObject, x: number, y: number, alpha = 1): void => this.piece(scene, object, object.time, x + object.plate.x, plate + object.plate.y + y, ON_PLATE, alpha);

    for (const object of leaving(caught, emptied, t)) {
      const { at, x, falls } = object.leaves;
      const since = t - at;
      const alpha = 1 - since / PLATE_GOES;
      if (falls) {
        draw(object, x, 75 * ease.inSine(since / PLATE_GOES), alpha);
        continue;
      }
      // away from the middle, up and down again
      const y = since < 250 ? tween(since, 0, -50, 250, ease.outSine) : tween(since - 250, -50, 0, 500, ease.inSine);
      draw(object, x + (object.plate.x / catcherScale) * 6 * (since / 1000), y, alpha);
    }
    for (const object of caught.slice(emptied)) if (object.caught && object.leaves.at > t) draw(object, catcher.at(t), 0);
  }

  /** An object as it was at `time`. */
  private piece(scene: Scene, object: CatchObject, time: number, x: number, y: number, times: number, alpha: number): void {
    const { chart, skin } = this;
    const { t } = scene;
    const size = chart.scale * chart.pieceScale(object, time) * times;
    const turn = radians(chart.turn(object, time));
    const { id, kind, from, hyper } = object;
    const look: PieceLook = {
      id,
      kind,
      colour: this.colour(object),
      shape: from % 4,
      hyper,
      border: times === 1 ? share(object.time - t, BORDER) : 0,
      since: t - object.time + chart.preempt,
      falls: chart.preempt,
      turn,
      size,
    };
    layer(scene.ctx, { x, y, turn, scale: size, alpha }, () => skin.piece(scene, look));
  }

  // ── the catcher ──────────────────────────────────────────────────────────

  private catcher(scene: Scene): void {
    const { chart, skin } = this;
    const { ctx, t } = scene;
    const { catcher, catcherScale, times, objects, hyperdashes } = chart;
    /** the catcher as it was at a time */
    const at = (time: number, colour: Colour, alpha = 1, scale = 1, up = 0): void =>
      layer(ctx, { x: catcher.at(time), y: LINE - up, scale: catcherScale * scale, wide: catcher.side(time), alpha }, () => skin.catcher(scene, { mood: chart.mood(time), colour, time }));

    at(t, blend(WHITE, skin.hyper, chart.hyperColour(t)));
    layer(ctx, { add: true }, () => {
      const reach = plateWidth(catcherScale) / 2;
      for (const object of objects.slice(firstFrom(times, t - BURST_SHOWS), firstAfter(times, t))) {
        const { time, plate, kind, combo } = object;
        if (!object.caught) continue;
        layer(ctx, { x: catcher.at(t), y: LINE, scale: catcherScale }, () =>
          skin.burst(scene, { x: plate.x, reach, since: t - time, colour: this.colour(object), droplet: kind === "droplet" || kind === "tiny", combo, seed: seedOf(time), scale: chart.scale }),
        );
      }
      for (let time = Math.ceil((t - TRAIL.goes) / TRAIL.every) * TRAIL.every; time <= t; time += TRAIL.every) {
        const hyper = chart.hyperAt(time);
        const alpha = TRAIL.alpha * (1 - ease.outQuint((t - time) / TRAIL.goes));
        if (alpha > UNSEEN && (hyper || catcher.dashes(time))) at(time, hyper ? skin.hyper : WHITE, alpha);
      }
      for (const { from } of hyperdashes) {
        const since = t - from;
        if (since < 0 || since >= START_GOES) continue;
        const gone = ease.in(since / START_GOES);
        at(from, skin.hyperStart, 1 - since / START_GOES, 0.95 + 0.25 * gone, 10 * gone);
      }
    });
  }
}

/** What's on its way off the plate: `emptied`: nothing from there on was on it when it last got empty. */
function leaving(caught: readonly CatchObject[], emptied: number, t: number): CatchObject[] {
  const all: CatchObject[] = [];
  for (let i = caught.length - 1; i >= 0; i--) {
    const object = caught[i];
    // whatever came before the end of a combo is gone by then
    if (i < emptied && object.last && t - object.time >= PLATE_GOES) break;
    if (object.caught && object.leaves.at <= t && t - object.leaves.at < PLATE_GOES) all.push(object);
  }
  return all.reverse();
}
