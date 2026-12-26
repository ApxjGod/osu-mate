/* triangles.ts: osu!lazer's triangles skin on the osu!taiko playfield. Its sizes, colours and timing are
 * lazer's (MIT, ppy Pty Ltd). */
import { MISS } from "../../lib/replay";
import { firstAfter } from "../../lib/sorted";
import type { TexRef } from "../../lib/skin/textures";
import { drawAsterisk, drawTriangles } from "../decor";
import { glowBox } from "../glow";
import { blend, box, type Canvas, type Colour, css, disc, hex, layer, ring, stretch, text, WHITE } from "../paint";
import { RESULT_LOOK } from "../results";

import { type Beat, wrap } from "../rhythm";
import { ease, share, tween } from "../tween";
import { DRUM, type Key, NOTE, STRIP, STRONG } from "./chart";
import type { HitLook, NoteLook, RollLook, Scene, SwellLook, TaikoSkin, TickLook } from "./skin";

const CENTRE = hex("#bb1177");
const RIM = hex("#2299bb");
export const ROLL = hex("#eeaa00");
export const HOT_ROLL = hex("#cc6600");
const SWELL_LIGHT = hex("#ffdd55");
/** the drum's halves while they're pressed */
const DRUM_CENTRE = hex("#ff66aa");
const DRUM_RIM = hex("#66ccff");

/** a note's white border, and what's inside of it */
const BORDER = 8;
const SYMBOL = NOTE;
/** the drum is this much smaller than its place, its halves this far apart */
const DRUM_SCALE = 0.9;
const GAP = 0.025 * DRUM;
const DRUM_INSIDE = 0.7;
/** things light up this long before a beat, ms */
const EARLY = 80;

export interface DrumPictures {
  outer: TexRef | null;
  outerHit: TexRef | null;
  inner: TexRef | null;
  innerHit: TexRef | null;
}

/** a press lights its part of the drum this fast, ms, and by how much */
const LIGHTS = 40;
const LIGHT = 0.5;

/** How lit a part of the drum is: presses soon after each other add up. `goes`: how long it takes to go. */
export function drumLight({ chart, t, rate }: Scene, key: Key, goes: number): number {
  const presses = chart.presses[key];
  const last = firstAfter(presses, t) - 1;
  let light = 0;
  for (let i = Math.max(0, last - 3); i <= last; i++) {
    const ms = ((i < last ? presses[i + 1] : t) - presses[i]) / rate;
    const full = Math.min(1, light + LIGHT);
    light = ms < LIGHTS ? tween(ms, light, full, LIGHTS, ease.outQuint) : tween(ms - LIGHTS, full, 0, goes, ease.outQuint);
  }
  return light;
}

/** And how much smaller the last press makes it. */
function drumScale({ chart, t, rate }: Scene, key: Key, goes: number): number {
  const presses = chart.presses[key];
  const ms = (t - presses[firstAfter(presses, t) - 1]) / rate;
  if (Number.isNaN(ms)) return 1;
  return ms < LIGHTS ? tween(ms, 1, 0.95, LIGHTS, ease.outQuint) : tween(ms - LIGHTS, 0.95, 1, goes, ease.outQuint);
}

/** What's missed falls down from the target and turns. */
export function fallDown(ctx: Canvas, since: number, alpha: number, draw: () => void): void {
  const down = tween(since, 0, 1, 800, ease.inQuint);
  layer(ctx, { y: down * 100, turn: (down * 40 * Math.PI) / 180, scale: tween(since, 1.6, 1, 100, ease.in), alpha }, draw);
}

/** How white a note flashes on kiai beats, 0 to 1. */
export function beatFlash({ chart, t }: Scene): number {
  const beat = chart.rhythm.beat(t + EARLY);
  if (!beat || !chart.rhythm.isKiai(beat.time)) return 0;
  return 0.15 * (1 - ease.outSine(share(t + EARLY - beat.time, beat.length * 0.75)));
}

export class TrianglesSkin implements TaikoSkin {
  constructor(private readonly drum: DrumPictures | null = null) {}

  // ── what's always there ──────────────────────────────────────────────────

  stage(scene: Scene): void {
    const { ctx, width } = scene;
    // a shadow around the strip
    const soft = 7.5;
    const high = STRIP + soft * 2;
    const shadow = ctx.createLinearGradient(0, -soft, 0, STRIP + soft);
    for (const [at, alpha] of [[0, 0], [(soft * 2) / high, 0.2], [1 - (soft * 2) / high, 0.2], [1, 0]]) shadow.addColorStop(at, `rgba(0,0,0,${alpha})`);
    ctx.fillStyle = shadow;
    ctx.fillRect(0, -soft, width, high);
    ctx.fillStyle = "rgba(0,0,0,.6)";
    ctx.fillRect(0, 0, width, STRIP);
    ctx.strokeStyle = "#000";
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, width - 2, STRIP - 2);
    // the drum's place, with a shadow on the strip
    ctx.fillStyle = "#111";
    ctx.fillRect(0, 0, DRUM, STRIP);
    const edge = ctx.createLinearGradient(DRUM, 0, DRUM + 10, 0);
    edge.addColorStop(0, "rgba(0,0,0,.6)");
    edge.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = edge;
    ctx.fillRect(DRUM, 0, 10, STRIP);
    layer(ctx, { x: DRUM / 2, y: DRUM / 2, scale: DRUM_SCALE }, () => this.drawDrum(scene));
  }

  protected drawDrum(scene: Scene): void {
    const { ctx } = scene;
    if (!this.drum) return;
    const { outer, outerHit, inner, innerHit } = this.drum;
    const half = (side: -1 | 1, rim: Key, centre: Key): void =>
      layer(ctx, { x: (side * GAP) / 2 }, () => {
        ctx.beginPath();
        ctx.rect(side < 0 ? -DRUM : 0, -DRUM / 2, DRUM, DRUM);
        ctx.clip();
        const part = (key: Key, plain: TexRef | null, lit: TexRef | null, size: number, tint: Colour): void => {
          const across = size * drumScale(scene, key, 1000);
          stretch(ctx, plain, -across / 2, -across / 2, across, across);
          layer(ctx, { alpha: drumLight(scene, key, 1000), add: true }, () => stretch(ctx, lit, -across / 2, -across / 2, across, across, tint));
        };
        part(rim, outer, outerHit, DRUM, DRUM_RIM);
        part(centre, inner, innerHit, DRUM * DRUM_INSIDE, DRUM_CENTRE);
      });
    half(-1, "leftRim", "leftCentre");
    half(1, "rightRim", "rightCentre");
  }

  target({ ctx }: Scene): void {
    const line = (STRIP * (1 - NOTE * STRONG)) / 2;
    layer(ctx, { alpha: 0.1 }, () => {
      ctx.fillStyle = "#fff";
      ctx.fillRect(-1.25, -STRIP / 2, 2.5, line);
      ctx.fillRect(-1.25, STRIP / 2 - line, 2.5, line);
      ring(ctx, 0, 0, STRIP * NOTE * STRONG, 2.5, "#fff");
    });
    layer(ctx, { alpha: 0.5 }, () => ring(ctx, 0, 0, STRIP * NOTE, 2.5, "#fff"));
  }

  bar({ ctx }: Scene, major: boolean): void {
    ctx.fillStyle = "#fff";
    if (!major) ctx.globalAlpha *= 0.75;
    ctx.fillRect(-1, 0, 2, STRIP);
    if (!major) return;
    // a triangle above it and one below, both pointing at it
    const [size, away] = [20, 10];
    ctx.beginPath();
    for (const [base, up] of [[-away - size, 1], [STRIP + away + size, -1]]) {
      ctx.moveTo(-size / 2, base);
      ctx.lineTo(size / 2, base);
      ctx.lineTo(0, base + (up * size * Math.sqrt(3)) / 2);
      ctx.closePath();
    }
    ctx.fill();
  }

  // ── what was hit ─────────────────────────────────────────────────────────

  burst({ ctx }: Scene, { since, both, rim, result }: HitLook): void {
    const strong = both === undefined ? 1 : tween(both, 1, STRONG, 50);
    const size = STRIP * NOTE * strong * tween(since, 1, 3, 1000, ease.outQuint);
    layer(ctx, { alpha: 0.15 * (1 - share(since, 500)), add: true }, () => {
      box(ctx, size, size, size);
      ctx.fillStyle = css(rim ? RIM : CENTRE);
      if (result !== MISS) ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 1;
      ctx.stroke();
    });
  }

  verdict(scene: Scene, look: HitLook): void {
    const { ctx } = scene;
    const { since, kiai, rim, result } = look;
    if (kiai) {
      const [width, height] = [STRIP * NOTE, STRIP * tween(since, 1, 3, 500, ease.outQuint)];
      layer(ctx, { alpha: 0.25 * (1 - share(since, 250)), add: true }, () => glowBox(ctx, -width / 2, -height / 2, width, height, width / 2, 60, rim ? RIM : CENTRE));
    }
    const { name, colour } = RESULT_LOOK[result];
    // the font is wider than osu!lazer's
    const word = (): void => layer(ctx, { wide: 0.85 }, () => text(ctx, name.toUpperCase(), 1, 0, 20, 700, colour, 2));
    const gone = share(since, 800);
    if (result === MISS) fallDown(ctx, since, 1 - gone, word);
    else layer(ctx, { y: STRIP * tween(since, -0.6, -1.5, 500), scale: tween(since, 0.9, 1, 500, ease.outElastic), alpha: 1 - ease.outQuint(gone) }, word);
  }

  // ── what's to hit ────────────────────────────────────────────────────────

  note(scene: Scene, { size, rim, kiai, id = -1, hit }: NoteLook): void {
    const { ctx } = scene;
    const inside = size * SYMBOL;
    drawPill(scene, { width: size, height: size, colour: rim ? RIM : CENTRE, kiai, seed: id, hit });
    if (rim) ring(ctx, 0, 0, inside, BORDER, "#fff");
    else disc(ctx, 0, 0, inside - BORDER * 2, "#fff");
  }

  roll(scene: Scene, { size, length, heat, kiai, id }: RollLook): void {
    layer(scene.ctx, { x: length / 2 }, () => drawPill(scene, { width: length + size, height: size, colour: blend(ROLL, HOT_ROLL, heat), kiai, seed: id }));
  }

  tick({ ctx }: Scene, look: TickLook): void {
    const size = look.size * 0.35;
    popTick(ctx, look, () => (look.first ? disc(ctx, 0, 0, size, "#fff") : ring(ctx, 0, 0, size, 5, "#fff")));
  }

  swell(scene: Scene, look: SwellLook): void {
    const { ctx } = scene;
    const { size, hits, needed, begun, over = 0, lasts } = look;
    const alpha = 1 - ease.out(share(over, 300));
    const done = hits.length / Math.max(1, needed);
    // each hit moves things towards where they should be, and they get there `half` by half
    const towards = (half: number): number[] => hits.map((since) => 1 - 2 ** (-since / half));
    layer(ctx, { alpha, scale: tween(over, 1, 1.4, 300) }, () => {
      const grown = towards(35).reduce((sum, part, i) => sum + part * (ringSize((i + 1) / needed) - ringSize(i / needed)), 1);
      const light = hits.reduce((sum, since, i) => sum + Math.max(0.1, (i + 1) / needed / 16) * 2 ** (-since / 250), done / 16);
      if (begun >= 0) layer(ctx, { alpha: Math.min(1, light) * 0.65, add: true }, () => disc(ctx, 0, 0, size * grown, css(SWELL_LIGHT)));
      layer(ctx, { scale: tween(begun - 100, 1, 5, 400, ease.outQuint), add: true }, () => {
        ring(ctx, 0, 0, size, 1.4, css(ROLL, 0.25));
        ring(ctx, 0, 0, size, 1, "#fff");
      });
    });
    const turn = (towards(500).reduce((sum, part) => sum + part, 0) / needed) * (lasts / 8);
    layer(ctx, { alpha }, () => this.swellNote(scene, look, (turn * Math.PI) / 180));
  }

  /** The note in a swell's middle, which turns as it's hit. */
  protected swellNote(scene: Scene, { size, kiai, id }: SwellLook, turn: number): void {
    const { ctx } = scene;
    drawPill(scene, { width: size, height: size, colour: ROLL, kiai, seed: id });
    layer(ctx, { turn }, () => drawAsterisk(ctx, size * SYMBOL - BORDER * 2));
  }
}

const ringSize = (done: number): number => 1 + Math.min(4, done * 5.2);

/** A tick that's hit gets larger as it goes. */
export function popTick(ctx: Canvas, { hit = 0 }: TickLook, draw: () => void): void {
  layer(ctx, { scale: tween(hit, 1, 1.4, 200, ease.outQuint), alpha: 1 - ease.outQuint(share(hit, 200)) }, draw);
}

interface Pill {
  width: number;
  height: number;
  colour: Colour;
  kiai: boolean;
  seed: number;
  hit?: number;
}

/** What notes, rolls and swells have in common: a glow, faint triangles, a white border and a flash. */
function drawPill(scene: Scene, { width, height, colour, kiai, seed, hit }: Pill): void {
  const { ctx, t, chart } = scene;
  glowBox(ctx, -width / 2, -height / 2, width, height, height / 2, kiai ? 32 : 8, colour, kiai ? kiaiGlow(t, chart.rhythm.beat(t + EARLY), (at) => chart.rhythm.isKiai(at)) : 1);
  const outline = (): void => box(ctx, width, height, height / 2);
  ctx.fillStyle = css(colour);
  outline();
  ctx.fill();
  layer(ctx, {}, () => {
    outline();
    ctx.clip();
    drawTriangles(ctx, width, height, t, seed);
  });
  box(ctx, width - BORDER, height - BORDER, height / 2);
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = BORDER;
  ctx.stroke();
  const flash = hit === undefined ? beatFlash(scene) : 0.9 * (1 - share(hit, 300));
  layer(ctx, { alpha: flash, add: true }, () => {
    outline();
    ctx.fillStyle = css(WHITE);
    ctx.fill();
  });
}

/** In kiai the glow is stronger at the start of every bar. */
function kiaiGlow(t: number, beat: Beat | null, isKiai: (t: number) => boolean): number {
  const usual = 0.5;
  if (!beat || !isKiai(beat.time)) return usual;
  const { time, index, meter, length } = beat;
  const ms = t + EARLY - (time - wrap(index, meter) * length);
  return ms < EARLY ? tween(ms, usual, 1, EARLY, ease.outQuint) : tween(ms - EARLY, 1, usual, length * 2, ease.outQuint);
}
