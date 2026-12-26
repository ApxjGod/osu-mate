/* triangles.ts: osu!lazer's triangles skin on the osu!mania playfield, and the bar lines and words argon has
 * from it. Sizes, colours and timing are lazer's (MIT, ppy Pty Ltd). */
import { glowBox } from "../glow";
import { BLACK, blend, box, type Colour, css, darken, fromBytes, hex, layer, lighten, text, WHITE, withAlpha } from "../paint";
import { RESULT_LOOK } from "../results";
import { chance, ease, share, tween } from "../tween";
import {
  between,
  type Burst,
  columnLight,
  eachColumn,
  HIT_LINE,
  type HoldLook,
  isMiddle,
  layOut,
  type ManiaSkin,
  type NoteLook,
  rounded,
  type Scene,
  slab,
  type Stage,
  upright,
  type Verdict,
  within,
} from "./skin";

const WIDTH = { usual: 80, middle: 70 };
const NOTE = { height: 12, round: 5 };
/** from the sides to the middle they take turns, which has its own */
const COLOURS = { outer: fromBytes([94, 0, 57]), inner: fromBytes([6, 84, 0]), middle: fromBytes([0, 48, 63]) };

/** how far above the line a result is */
const VERDICT_UP = 180;

/** the light in a held body changes this often, ms */
const FLICKER = 50;
/** how bright a body's middle, quarters and sides are */
const BODY: [at: number, alpha: number][] = [[0, 0.5], [0.3, 0.12], [0.5, 0], [0.7, 0.12], [1, 0.5]];

/** the square on a key */
const ICON = { size: 8, border: 2, round: 2, y: 20 };

export class TrianglesSkin implements ManiaSkin {
  readonly stage: Stage;
  private readonly colours: Colour[];

  constructor(keys: number) {
    const all = Array.from({ length: keys }, (_, i) => i);
    this.stage = { ...layOut(all.map((i) => (isMiddle(i, keys) ? WIDTH.middle : WIDTH.usual))), hit: HIT_LINE, margin: 0 };
    this.colours = all.map((i) => (isMiddle(i, keys) ? COLOURS.middle : Math.min(i, keys - 1 - i) % 2 ? COLOURS.inner : COLOURS.outer));
  }

  back(scene: Scene): void {
    const { ctx, top, bottom, stage } = scene;
    slab(ctx, stage.width, top, bottom, "#000");
    eachColumn(scene, (i, width) => {
      const colour = this.colours[i];
      const middle = (top + bottom) / 2;
      slab(ctx, width, top, bottom, css(darken(colour, 5)));
      layer(ctx, { alpha: columnLight(scene, i), add: true }, () => slab(ctx, width, middle, bottom, between(ctx, middle, bottom, withAlpha(colour, 0), withAlpha(colour, 0.6))));
    });
  }

  bar(scene: Scene, major: boolean): void {
    drawBar(scene, major);
  }

  target(scene: Scene): void {
    const { ctx } = scene;
    eachColumn(scene, (i, width) => {
      slab(ctx, width, -NOTE.height, 0, "rgba(0,0,0,.6)");
      glowBox(ctx, width / -2, -2, width, 2, 0, 5, withAlpha(this.colours[i], 0.5));
      slab(ctx, width, -2, 0, "#fff");
    });
  }

  note({ ctx }: Scene, { column, width }: NoteLook): void {
    const colour = this.colours[column];
    glowBox(ctx, width / -2, -NOTE.height, width, NOTE.height, NOTE.round, 10, withAlpha(lighten(colour, 1), 0.2));
    rounded(ctx, width, -NOTE.height, 0, NOTE.round);
    ctx.fillStyle = "#fff";
    ctx.fill();
    ctx.save();
    ctx.clip();
    slab(ctx, width, NOTE.height / -2, 0, css(lighten(colour, 0.9), 0.1));
    ctx.restore();
  }

  hold(scene: Scene, look: HoldLook): void {
    const { ctx } = scene;
    const { column, width, from, to, held, since } = look;
    const half = NOTE.height / 2;
    // only what's above the head; its end may glow beyond the column
    within(ctx, width + 40, Math.min(-half, -to - NOTE.height), -half, () => {
      if (to > from) {
        const colour = this.colours[column];
        const lit = held && Math.floor(since / FLICKER) % 2 === 0;
        const inside = ctx.createLinearGradient(width / -2, 0, width / 2, 0);
        for (const [at, alpha] of BODY) inside.addColorStop(at, css(withAlpha(lit ? lighten(colour, 0.2) : colour, alpha)));
        layer(ctx, { add: true }, () => {
          for (const fill of [css(withAlpha(colour, 0.7)), inside]) slab(ctx, width, -to - half, -from - half, fill);
        });
      }
      layer(ctx, { y: -to }, () => this.note(scene, look));
    });
    this.note(scene, look);
  }

  front(scene: Scene): void {
    const { ctx, t, rate, chart, stage } = scene;
    eachColumn(scene, (i, width) => {
      slab(ctx, width, 0, stage.hit, between(ctx, 0, stage.hit, withAlpha(BLACK, 0), withAlpha(BLACK, 0.5)));
      const { down, pressed, released } = chart.key(i, t);
      const held = (t - pressed) / rate;
      const grown = held < 50 ? tween(held, 1, 1.4, 50, ease.outQuint) : tween(held - 50, 1.4, 1.3, 250, ease.outQuint);
      const scale = down ? grown : tween((t - released) / rate, 1.3, 1, 125, ease.outQuint);
      layer(ctx, { y: ICON.y, scale }, () => {
        const { size, border, round } = ICON;
        glowBox(ctx, size / -2, size / -2, size, size, round, 5, withAlpha(this.colours[i], 0.5), 1, { stroke: border });
        box(ctx, size, size, round);
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = border;
        ctx.stroke();
      });
    });
  }

  /** It pops in, then shrinks away. */
  verdict(scene: Scene, { result, since }: Verdict): void {
    const { ctx } = scene;
    const pop = (ms: number): number => tween(ms, 0.8, 1, 250, ease.outElastic);
    const later = since - 50;
    const scale = later < 0 ? pop(since) : tween(later, pop(50), 0.75, 250);
    const { name, colour } = RESULT_LOOK[result];
    upright(scene, -VERDICT_UP, () =>
      layer(ctx, { alpha: 1 - share(later, 200), scale, wide: 0.85 }, () => text(ctx, name.toUpperCase(), 1, 0, 25, 700, css(hex(colour)), 2)),
    );
  }

  /** A light that widens along the line, a brighter one inside it and two thin rays. */
  burst({ ctx }: Scene, { column, width, since, seed }: Burst): void {
    const colour = this.colours[column];
    const alpha = 1 - ease.out(share(since, 200));
    const lit = (across: number, height: number, round: number, blur: number, shade: Colour, strength = 1): void => {
      glowBox(ctx, across / -2, height / -2, across, height, round, blur, shade, strength);
      box(ctx, across, height, round);
      ctx.fillStyle = css(shade);
      ctx.fill();
    };
    ctx.translate(0, NOTE.height / -2);
    ctx.scale(1, 0.6);
    layer(ctx, { alpha: alpha * (1 - share(since, 400)) }, () => {
      const height = NOTE.height * 0.8;
      lit(width * 0.8 * tween(since, 1, 5, 200, ease.outQuint), height, height / 2, 200, withAlpha(blend(colour, WHITE, 0.1), 0.3), 0.3);
    });
    layer(ctx, { alpha }, () => {
      const scale = tween(since, 1, 1.4, 200, ease.outQuint);
      lit(width * scale, NOTE.height * scale, (NOTE.height / 2) * scale, 50, blend(colour, WHITE, 0.6));
      const random = chance(seed + 7);
      const ray = blend(colour, WHITE, 0.4);
      for (const turn of [random(), random()]) layer(ctx, { turn: ((turn * 30 - 15) * Math.PI) / 180 }, () => lit(width * 0.01, NOTE.height * 10, 0, 40, ray));
    });
  }
}

/** A thin line over the stage; the first one of a timing point is stronger and goes on a little beside it. */
export function drawBar({ ctx, stage: { width } }: Scene, major: boolean): void {
  const [height, alpha] = major ? [1.7, 0.5] : [1.2, 0.2];
  slab(ctx, width, height / -2, height / 2, css(withAlpha(WHITE, alpha)));
  if (!major) return;
  layer(ctx, { add: true }, () => {
    for (const side of [-1, 1]) {
      const [from, to] = [(side * width) / 2, side * (width / 2 + 10)];
      const fill = ctx.createLinearGradient(from, 0, to, 0);
      fill.addColorStop(0, css(withAlpha(WHITE, alpha * 0.3)));
      fill.addColorStop(1, css(withAlpha(WHITE, 0)));
      ctx.fillStyle = fill;
      ctx.fillRect(Math.min(from, to), height / -2, 10, height);
    }
  });
}
