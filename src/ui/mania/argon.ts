/* argon.ts: osu!lazer's argon skins on the osu!mania playfield. Their sizes, colours and timing are
 * lazer's (MIT, ppy Pty Ltd). */
import { MISS } from "../../lib/replay";
import { glowBox, glowCircle } from "../glow";
import { ARROW, BLACK, blend, box, type Canvas, type Colour, css, darken, disc, drawGlyph, hex, layer, lighten, ring, text, WHITE, withAlpha } from "../paint";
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
import { drawBar } from "./triangles";

const WIDTH = 60;
const MARGIN = 30;
const ROUND = 3.4;
/** a note, and how much of it is in its colour */
const NOTE = 42;
const FACE = NOTE * 0.82;
/** the bar on top of a key, which is the line notes are hit at */
const LINE = ROUND * 2;

const PALETTE: Record<string, Colour> = {
  y: hex("#ffc528"),
  o: hex("#fc6d01"),
  p: hex("#d5235a"),
  v: hex("#cb3cec"),
  c: hex("#48c6ff"),
  g: hex("#64c05c"),
  m: hex("#a96aff"),
};
/** the columns' colours for each number of keys, from 1 to 10 */
const COLUMNS = ["y", "gc", "gmc", "yopv", "poygc", "pogcop", "popmpop", "vpogcopv", "vpoymyopv", "vpoygcyopv"];
/** and for more than that, over and over */
const MORE = "yopvcg";

export const argonColours = (keys: number): Colour[] =>
  Array.from({ length: keys }, (_, i) => PALETTE[COLUMNS[keys - 1]?.[i] ?? (isMiddle(i, keys) ? "m" : MORE[i % MORE.length])]);

/** a held body gets brighter and darker, each in this many ms */
const PULSE = 80;

const VERDICT_UP = 180;
/** the rings that fly out of a word: how large each is */
const RINGS = [9, 9, 9, 9, 14, 14, 14, 14];

export class ArgonSkin implements ManiaSkin {
  readonly stage: Stage;
  private readonly colours: Colour[];

  /** `pro`: hits don't get a word */
  constructor(keys: number, private readonly pro = false) {
    this.colours = argonColours(keys);
    this.stage = { ...layOut(this.colours.map((_, i) => (isMiddle(i, keys) ? WIDTH * 2 : WIDTH))), hit: HIT_LINE, margin: MARGIN };
  }

  back(scene: Scene): void {
    const { ctx, stage } = scene;
    const [top, bottom] = [scene.top + stage.margin, stage.hit];
    eachColumn(scene, (i, width) => {
      const colour = this.colours[i];
      const middle = (top + bottom) / 2;
      rounded(ctx, width, top, bottom, ROUND);
      ctx.clip();
      slab(ctx, width, top, bottom, css(withAlpha(darken(colour, 3), 0.8)));
      layer(ctx, { alpha: columnLight(scene, i), add: true }, () => slab(ctx, width, middle, bottom, between(ctx, middle, bottom, withAlpha(colour, 0), withAlpha(colour, 0.6))));
    });
  }

  bar(scene: Scene, major: boolean): void {
    drawBar(scene, major);
  }

  target(scene: Scene): void {
    const { ctx } = scene;
    ctx.globalCompositeOperation = "lighter";
    eachColumn(scene, (_, width) => {
      rounded(ctx, width, -FACE, 0, ROUND);
      ctx.fillStyle = "rgba(255,255,255,.3)";
      ctx.fill();
    });
  }

  // ── notes ────────────────────────────────────────────────────────────────

  note({ ctx }: Scene, { column, width }: NoteLook): void {
    this.piece(ctx, width, this.colours[column]);
    layer(ctx, { y: NOTE / -2 + 4, turn: Math.PI / 2 }, () => drawGlyph(ctx, ARROW.one, 20, "#fff", 0, [0.7, 1]));
  }

  hold({ ctx }: Scene, { column, width, from, to, held, time, since }: HoldLook): void {
    const colour = this.colours[column];
    const dark = css(darken(colour, 0.6));
    const strength = held ? pulse(time, since) : 0;
    const light = css(withAlpha(lighten(colour, 0.2), 0.3 * strength));
    const half = NOTE / 2;
    const lit = (top: number, bottom: number): void => {
      slab(ctx, width, top, bottom, dark);
      if (strength) layer(ctx, { add: true }, () => slab(ctx, width, top, bottom, light));
    };
    within(ctx, width, Math.min(-half, -to - NOTE), -half, () => {
      if (to > from) {
        layer(ctx, {}, () => {
          rounded(ctx, width, -to - half, -from - half, ROUND);
          ctx.clip();
          lit(-to - half, -from - half);
        });
      }
      layer(ctx, { y: -to }, () => {
        rounded(ctx, width, -NOTE, 0, ROUND);
        ctx.clip();
        slab(ctx, width, -NOTE, NOTE * -0.1, between(ctx, -NOTE, NOTE * -0.1, withAlpha(BLACK, 0), BLACK));
        rounded(ctx, width, -FACE, 0, ROUND);
        ctx.clip();
        lit(-FACE, 0);
        layer(ctx, { add: true }, () => slab(ctx, width, -FACE, FACE / -2, between(ctx, -FACE, FACE / -2, withAlpha(colour, 0.4), withAlpha(colour, 0))));
      });
    });
    this.piece(ctx, width, colour);
    layer(ctx, { y: 2 - half }, () => {
      box(ctx, 20, 5, 2.5);
      ctx.fillStyle = "#fff";
      ctx.fill();
    });
  }

  /** What a note and a hold's head have in common: its shadow, its face and a bright edge below. */
  private piece(ctx: Canvas, width: number, colour: Colour): void {
    layer(ctx, {}, () => {
      rounded(ctx, width, -NOTE, 0, ROUND);
      ctx.clip();
      slab(ctx, width, -NOTE, 0, between(ctx, -NOTE, 0, withAlpha(BLACK, 0), BLACK));
      rounded(ctx, width, -FACE, 0, ROUND);
      ctx.fillStyle = between(ctx, -FACE, 0, lighten(colour, 0.1), colour);
      ctx.fill();
      rounded(ctx, width, -LINE, 0, ROUND);
      ctx.fillStyle = "#fff";
      ctx.fill();
    });
  }

  // ── keys ─────────────────────────────────────────────────────────────────

  front(scene: Scene): void {
    eachColumn(scene, (i, width) => this.key(scene, i, width));
  }

  private key({ ctx, chart, t, rate, stage }: Scene, column: number, width: number): void {
    const colour = this.colours[column];
    const light = blend(colour, WHITE, 0.2);
    const { down, pressed, released } = chart.key(column, t);
    const [held, since] = [(t - pressed) / rate, (t - released) / rate];
    const on = down ? tween(held, 0, 1, 70, ease.outQuint) : tween(since, 1, 0, 800, ease.outQuint);

    const filled = (ms: number): number => (ms < 70 ? tween(ms, 0, 1, 70, ease.outQuint) : tween(ms - 70, 1, 0.8, 500));
    const emptied = (ms: number): number => (ms < 50 ? tween(ms, filled((released - pressed) / rate), 0.3, 50, ease.outQuint) : tween(ms - 50, 0.3, 0, 800, ease.outQuint));
    layer(ctx, { alpha: down ? filled(held) : emptied(since) }, () => {
      const flash = down ? tween(held, 1, 0, 200, ease.outQuint) : 0;
      rounded(ctx, width, -LINE, stage.hit, ROUND);
      ctx.fillStyle = css(blend(darken(colour, 0.2), lighten(colour, 0.8), flash));
      ctx.fill();
    });

    glowBox(ctx, width / -2, -LINE, width, LINE, ROUND, down ? 20 * on : 25 - 5 * on, light, 0.4 * on);
    rounded(ctx, width, -LINE, 0, ROUND);
    ctx.fillStyle = css(blend(hex("#c4c4c4"), WHITE, on));
    ctx.fill();

    layer(ctx, { y: MARGIN - LINE, scale: down ? 1 - 0.1 * on : tween(since, 0.9, 1, 200, ease.outQuint) }, () => {
      glowBox(ctx, -9, -5, 18, 10, 5, 20, light, 0.1 * on, { stroke: 4 });
      box(ctx, 18, 10, 5);
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 4;
      ctx.stroke();
    });
    layer(ctx, { y: stage.hit - MARGIN, add: true }, () => {
      for (const [x, y] of [[0, -4.2], [-7, 4.2], [7, 4.2]]) {
        glowCircle(ctx, x, y, 8, 30 + 30 * on, light, 0.2 * on);
        disc(ctx, x, y, 8, css(blend(colour, WHITE, on)));
      }
    });
  }

  // ── what a hit does ──────────────────────────────────────────────────────

  burst({ ctx }: Scene, { column, width, since }: Burst): void {
    const colour = this.colours[column];
    layer(ctx, { alpha: 1 - ease.out(share(since, 200)) }, () => {
      glowBox(ctx, width / -2, -FACE, width, FACE, ROUND, 60, colour);
      rounded(ctx, width, -FACE, 0, ROUND);
      ctx.fillStyle = css(blend(colour, WHITE, 0.8));
      ctx.fill();
    });
  }

  /** The word gets larger as it goes, and rings fly out of it. */
  verdict(scene: Scene, { result, since, seed }: Verdict): void {
    if (this.pro) return;
    const { ctx } = scene;
    const { name, colour } = RESULT_LOOK[result];
    const shade = css(hex(colour));
    upright(scene, -VERDICT_UP, () =>
      layer(ctx, { alpha: 1 - share(since, 800), add: true }, () => {
        layer(ctx, { scale: tween(since, 1, 1.4, 1800, ease.outQuint) }, () => text(ctx, name.toUpperCase(), 5, 0, 28, 400, shade, 10));
        if (result === MISS) return;
        const random = chance(seed + 1);
        layer(ctx, { alpha: 1 - ease.outQuint(share(since, 1000)) }, () => {
          for (const size of RINGS) {
            const way = random() * 360;
            const far = 26 + random() * 26;
            const out = tween(since, far * 0.3, far, 600, ease.outQuint);
            ring(ctx, Math.cos(way) * out, Math.sin(way) * out, size, 4, shade);
          }
        });
      }),
    );
  }
}

/** How bright a held body is: up and down in step with the song. */
function pulse(time: number, since: number): number {
  // it waits for the next full turn
  const at = since - (2 * PULSE - (time % (2 * PULSE)));
  if (at < 0) return 0;
  const [turn, ms] = [Math.floor(at / (2 * PULSE)), at % (2 * PULSE)];
  return ms < PULSE ? tween(ms, turn ? 0.5 : 0, 1, PULSE, ease.outSine) : tween(ms - PULSE, 1, 0.5, PULSE, ease.inSine);
}
