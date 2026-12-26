/* triangles.ts: osu!lazer's "triangles" skin on the osu! playfield (MIT, ppy Pty Ltd). */
import { drawAsterisk, drawTriangles } from "../decor";
import { glowBox, glowCircle } from "../glow";
import { ease, share, tween } from "../tween";
import { ARROW, box, type Colour, css, darken, disc, drawGlyph, hex, layer, ring, sprite, text, WHITE, withAlpha } from "../paint";
import { RADIUS } from "./chart";
import { arrowScale, CURSOR, cursorScale, DEFAULT_COLOURS, defaultApproach, drawTrail, falling, followCircle, HALF, isMiss, type Pictures, resultName, SIZE, SPINNER_SIZE, spinnerMotion, tickColour, TRAIL } from "./defaults";
import type { ArrowLook, BallLook, BodyLook, CircleLook, CursorLook, OsuSkin, ResultPiece, Scene, SpinnerLook, TickLook, TrailPart } from "./skin";

/** how much of a slider is its border, and in how many steps the rest gets see-through */
const BORDER = 0.128;
const STEPS = 10;
const RING = 9;
const ORANGE = "#ffa500";
const SPINNER = hex("#44aadd");
const CLEARED = hex("#ffdd55");
const SPINNER_MARKS = 8;

export class TrianglesSkin implements OsuSkin {
  readonly colours = DEFAULT_COLOURS;
  readonly trailKind;

  constructor(private readonly pictures: Pictures) {
    this.trailKind = { lasts: 300, every: TRAIL / 2.5 };
  }

  body(colour: Colour): BodyLook {
    const inside = Array.from({ length: STEPS }, (_, i) => [BORDER + ((1 - BORDER) * i) / STEPS, withAlpha(colour, (0.8 - (0.5 * i) / STEPS) * colour[3])] as const);
    return { radius: RADIUS, bands: [[0, WHITE], ...inside] };
  }

  /** The disc in its colour, with triangles going up on it. */
  private disc({ ctx, t }: Scene, colour: Colour, seed?: number): void {
    layer(ctx, {}, () => {
      ctx.beginPath();
      ctx.arc(0, 0, RADIUS, 0, Math.PI * 2);
      ctx.clip();
      if (!sprite(ctx, this.pictures.disc, 0, 0, { scale: HALF, tint: colour })) disc(ctx, 0, 0, SIZE, css(colour));
      if (seed !== undefined) layer(ctx, { alpha: 0.5, add: true }, () => drawTriangles(ctx, SIZE, SIZE, t, seed));
    });
  }

  private glow({ ctx }: Scene, colour: Colour, alpha: number): void {
    layer(ctx, { alpha, add: true }, () => sprite(ctx, this.pictures.glow, 0, 0, { scale: HALF, tint: colour }));
  }

  circle(scene: Scene, { id, part, colour, number, white, hit }: CircleLook): void {
    if (part === "end") return;
    const { ctx, t } = scene;
    const since = hit ?? -1;
    // it goes with a flash, 40 ms after it's hit
    const flashed = since >= 40;
    layer(ctx, { scale: tween(since, 1, 1.5, 400, ease.out), alpha: flashed ? 1 - share(since - 40, 800) : 1 }, () => {
      this.glow(scene, colour, 0.5 * (1 - share(since, 400)));
      if (!flashed) {
        this.disc(scene, colour, id + 1);
        if (number) text(ctx, String(number), 0, 1, 36, 600, css(white));
        ring(ctx, 0, 0, SIZE, RING, css(white));
      }
      if (hit === undefined) return;
      layer(ctx, { alpha: 0.8 * (flashed ? 1 - share(since - 40, 100) : share(since, 40)), add: true }, () => disc(ctx, 0, 0, SIZE, "#fff"));
      layer(ctx, { alpha: 0.2 * share(since, 40), add: true }, () => {
        ctx.beginPath();
        ctx.arc(0, 0, RADIUS, 0, Math.PI * 2);
        ctx.clip();
        drawTriangles(ctx, SIZE, SIZE, t, id + 7);
      });
    });
  }

  approach(scene: Scene, colour: Colour): void {
    defaultApproach(scene, this.pictures, colour);
  }

  tick({ ctx }: Scene, look: TickLook): void {
    layer(ctx, { alpha: 0.3 }, () => disc(ctx, 0, 0, 16, css(tickColour(look))));
    ring(ctx, 0, 0, 16, 4, look.missed ? css(tickColour(look)) : "#fff");
  }

  arrow({ ctx }: Scene, look: ArrowLook): void {
    layer(ctx, { scale: arrowScale(look), add: true }, () => drawGlyph(ctx, ARROW.wide, SIZE * 0.35, css(look.white)));
  }

  ball({ ctx }: Scene, look: BallLook): void {
    const circle = followCircle(look);
    layer(ctx, { alpha: circle.alpha, add: true }, () => {
      const across = SIZE * circle.scale;
      layer(ctx, { alpha: 0.2 }, () => disc(ctx, 0, 0, across, ORANGE));
      ring(ctx, 0, 0, across, 5, ORANGE);
    });
    const { begun, ended, followed, left } = look;
    if (begun < 0) return;
    // it's lit while it's followed
    const [dark, lit] = [0.05, 0.3];
    const light = left !== undefined ? tween(left, lit, dark, 200, ease.outQuint) : tween(followed ?? 0, dark, lit, 200, ease.outQuint);
    layer(ctx, { scale: tween(ended, 1, 1.4, 450, ease.out), alpha: tween(ended, 1, 0, 112.5, ease.out), add: true }, () => {
      layer(ctx, { alpha: light }, () => disc(ctx, 0, 0, SIZE, "#fff"));
      ring(ctx, 0, 0, SIZE, 10, "#fff");
    });
  }

  spinner(scene: Scene, look: SpinnerLook): void {
    const { ctx, t } = scene;
    const { disc: size, middle, drift } = spinnerMotion(look, t, 0.5);
    const colour = look.cleared ? CLEARED : SPINNER;
    const dark = darken(colour, 1);
    layer(ctx, { scale: tween(t - look.end, 1.3, 1.56, 320, ease.out), turn: (drift * Math.PI) / 180 }, () => {
      if (size > 0) {
        layer(ctx, { scale: size, turn: (look.turn * Math.PI) / 180 }, () => {
          glowCircle(ctx, 0, 0, SPINNER_SIZE, 40, colour, 1, { hollow: true });
          // fuller with each turn
          const filled = SPINNER_SIZE * (0.2 + 0.8 * look.done);
          layer(ctx, { alpha: look.turning ? 0.4 : 0.2 }, () => {
            glowCircle(ctx, 0, 0, filled, 40, dark, 1, { hollow: true });
            disc(ctx, 0, 0, filled, css(dark));
          });
          for (let i = 0; i < SPINNER_MARKS; i++) {
            const turn = (i / SPINNER_MARKS) * Math.PI * 2;
            const away = 0.415 * SPINNER_SIZE;
            layer(ctx, { x: Math.sin(turn) * away, y: Math.cos(turn) * away, turn: Math.PI / 2 - turn, alpha: 0.4, add: true }, () => {
              glowBox(ctx, -30, -5, 60, 10, 5, 20, dark, 0.8);
              box(ctx, 60, 10, 5);
              ctx.fillStyle = css(dark);
              ctx.fill();
            });
          }
        });
      }
      if (middle <= 0) return;
      layer(ctx, { scale: middle }, () => {
        this.glow(scene, colour, 0.5);
        this.disc(scene, colour);
        ring(ctx, 0, 0, SIZE, RING, "#fff");
        layer(ctx, { turn: (look.turn * Math.PI) / 360 }, () => drawAsterisk(ctx, 48));
      });
    });
    spinnerSpeed(scene, look, [132, 24], [156, 12]);
  }

  followPoint({ ctx }: Scene): void {
    layer(ctx, { add: true }, () => {
      glowCircle(ctx, 0, 0, 8, 4, WHITE, 0.2);
      layer(ctx, { alpha: 0.5 }, () => disc(ctx, 0, 0, 8, "#fff"));
    });
  }

  result(scene: Scene, { result, since }: ResultPiece): void {
    const { ctx } = scene;
    const name = (wide: number): void => layer(ctx, { wide }, () => resultName(scene, result, 700, 2));
    layer(ctx, { alpha: 1 - share(since, 800) }, () => {
      if (isMiss(result)) falling(scene, since, () => name(0.85));
      else name(tween(since, 0.8, 1.2, 1800, ease.outQuint));
    });
  }

  trail(scene: Scene, parts: readonly TrailPart[]): void {
    drawTrail(scene, parts, this.pictures.trail, TRAIL, 1.7);
  }

  cursor({ ctx }: Scene, look: CursorLook): void {
    layer(ctx, { scale: cursorScale(look) }, () => {
      glowCircle(ctx, 0, 0, CURSOR, 5, hex("#ffc0cb"), 0.5);
      ring(ctx, 0, 0, CURSOR, CURSOR / 3, "rgba(255,255,255,.5)");
      ring(ctx, 0, 0, CURSOR, CURSOR / 6, "#fff");
    });
    glowCircle(ctx, 0, 0, CURSOR * 0.14, 8, WHITE);
    disc(ctx, 0, 0, CURSOR * 0.14, "#225dcc");
  }
}

type Line = [y: number, size: number];

/** How fast it's turned, below its middle. */
export function spinnerSpeed({ ctx, t }: Scene, { start, fadeIn, speed }: SpinnerLook, number: Line, words: Line): void {
  layer(ctx, { alpha: share(t - start, fadeIn) }, () => {
    text(ctx, String(Math.trunc(Math.max(0, speed))), 0, ...number, 600, "#fff");
    text(ctx, "SPINS PER MINUTE", 0, ...words, 600, "#fff");
  });
}
