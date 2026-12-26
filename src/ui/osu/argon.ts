/* argon.ts: osu!lazer's "argon" skin and its pro version on the osu! playfield (MIT, ppy Pty Ltd). */
import { GREAT, OK } from "../../lib/replay";
import { glowBox, glowCircle, pixelsPer } from "../glow";
import { chance, ease, share, tween } from "../tween";
import { arc, ARROW, blend, box, type Colour, css, darken, disc, downwards, drawGlyph, hex, layer, ring, sprite, text, WHITE, withAlpha } from "../paint";
import { RADIUS } from "./chart";
import { arrowScale, beat, CURSOR, cursorScale, defaultApproach, drawTrail, falling, followCircle, isMiss, type Pictures, resultColour, resultName, SIZE, SPINNER_SIZE, spinnerMotion, tickColour, TRAIL } from "./defaults";
import type { ArrowLook, BallLook, BodyLook, CircleLook, CursorLook, OsuSkin, ResultPiece, Scene, SpinnerLook, TickLook, TrailPart } from "./skin";
import { spinnerSpeed } from "./triangles";

export const ARGON_COLOURS: readonly Colour[] = ["#f17400", "#00f135", "#0052f1", "#f10000", "#e8eb00", "#5c00f1"].map((code) => hex(code));

/** a circle from the outside in: a ring, a gradient, another and the middle */
const RING = SIZE * (2 / 58);
const EDGE = RING * 2.5;
const OUTER = SIZE - RING * 4;
const INNER = OUTER - EDGE * 2;
const MIDDLE = INNER - EDGE * 2;

const PINK = hex("#fc618f");
const DARK_PINK = hex("#bb1a41");
const CYAN = hex("#abffff");
const SPINNER_MARKS = 25;
/** how much of the circle each of a spinner's bars goes over */
const BAR = 0.15;

/** the circles that fly out of a result: how many and how far */
const SPARKS: Partial<Record<number, [count: number, far: number]>> = { [GREAT]: [8, 58], [OK]: [4, 34.8] };
const FEW_SPARKS: [number, number] = [3, 17.4];

export class ArgonSkin implements OsuSkin {
  readonly colours = ARGON_COLOURS;
  readonly trailKind = { lasts: 300, every: 1 };

  constructor(private readonly pictures: Pictures, private readonly pro: boolean) {}

  body(colour: Colour): BodyLook {
    const radius = OUTER / 2;
    return {
      radius,
      bands: [
        [0, colour],
        [EDGE / radius, withAlpha(darken(colour, 4), this.pro ? 0.92 : 0.98)],
      ],
    };
  }

  circle({ ctx }: Scene, { part, colour, number, white, hit }: CircleLook): void {
    if (part === "end") return;
    const since = hit ?? -1;
    const dark = css(darken(colour, 4));
    layer(ctx, { alpha: tween(since, 1, 0, 800, ease.out) }, () => {
      const filled = tween(since, 1, 0, 150, ease.outQuint);
      if (part === "circle") layer(ctx, { alpha: filled }, () => disc(ctx, 0, 0, SIZE - 1, dark));
      // a moment after it's hit it flashes white, shrinks and is gone
      const flash = since - 12.5;
      layer(ctx, { alpha: tween(flash - 80, 1, 0, 150, ease.outQuint) }, () => {
        const across = tween(flash, OUTER, OUTER * 0.8, 400, ease.outElasticHalf);
        const bright = share(flash, 80);
        disc(ctx, 0, 0, across, downwards(ctx, 0, across, blend(colour, WHITE, bright), blend(darken(colour, 0.1), WHITE, bright)));
      });
      layer(ctx, { alpha: filled }, () => {
        disc(ctx, 0, 0, INNER, downwards(ctx, 0, INNER, darken(colour, 0.5), darken(colour, 0.6)));
        disc(ctx, 0, 0, MIDDLE, dark);
      });
      if (number) layer(ctx, { alpha: 1 - share(since, 75) }, () => text(ctx, String(number), 0, -2, 46, 700, css(white)));
      if (hit === undefined) {
        ring(ctx, 0, 0, SIZE, RING, css(white));
        return;
      }
      layer(ctx, { add: true }, () => glowCircle(ctx, 0, 0, RADIUS, RADIUS * 1.2, colour, tween(hit, 0, 1, 150, ease.outQuint)));
      // the ring goes from white to the colour, faster at the bottom
      const across = tween(hit, SIZE, SIZE * 0.8 + RING, 400, ease.outElasticHalf);
      const gone = share(hit, 800);
      const now = blend(WHITE, colour, gone);
      ring(ctx, 0, 0, across, RING, downwards(ctx, 0, across, withAlpha(now, now[3] * (1 - gone / 2)), withAlpha(now, now[3] * (1 - gone))));
    });
  }

  approach(scene: Scene, colour: Colour): void {
    defaultApproach(scene, this.pictures, colour);
  }

  tick({ ctx }: Scene, look: TickLook): void {
    ring(ctx, 0, 0, 12, 3, css(tickColour(look)));
  }

  arrow({ ctx }: Scene, look: ArrowLook): void {
    const scale = arrowScale(look);
    const isHit = look.hit !== undefined;
    // the edge goes back as the arrow gets larger; once it's hit both grow
    layer(ctx, { scale: isHit ? scale : 1 }, () => {
      sprite(ctx, this.pictures.edge, isHit ? 0 : beat(look.beating, 0, -12), 0, { max: [OUTER, OUTER] });
      layer(ctx, { scale: isHit ? 1 : scale }, () => {
        box(ctx, 40, 20, 10);
        ctx.fillStyle = css(look.white);
        ctx.fill();
        drawGlyph(ctx, ARROW.two, 16, css(darken(look.colour, 4)));
      });
    });
  }

  ball({ ctx }: Scene, look: BallLook): void {
    const { colour, begun, ended, direction } = look;
    const shaded = (across: number): CanvasGradient => downwards(ctx, 0, across, colour, darken(colour, 0.5));
    const circle = followCircle(look);
    layer(ctx, { alpha: circle.alpha, add: true }, () => {
      const across = SIZE * circle.scale;
      layer(ctx, { alpha: 0.3 }, () => disc(ctx, 0, 0, across, shaded(across)));
      ring(ctx, 0, 0, across, 4, shaded(across));
    });
    if (begun < 0) return;
    const arrow = ended < 0 ? tween(begun, 0, 1, 200, ease.outElasticHalf) : tween(ended, 1, 0.9, 200, ease.outQuint);
    layer(ctx, { alpha: tween(begun, 0, 1, 200, ease.outQuint) * tween(ended, 1, 0, 50, ease.outQuint) }, () => {
      disc(ctx, 0, 0, OUTER, shaded(OUTER));
      ring(ctx, 0, 0, OUTER, EDGE, "#fff");
      layer(ctx, { turn: direction }, () => drawGlyph(ctx, ARROW.one, 48, "#fff", 0, [0.6 * arrow, 0.8 * arrow]));
    });
  }

  spinner(scene: Scene, look: SpinnerLook): void {
    const { ctx, t } = scene;
    const { disc: size, middle, drift } = spinnerMotion(look, t, 0.8);
    const { done, cleared, turning, end, turn } = look;
    const inside = SPINNER_SIZE - 16;
    if (size > 0) {
      layer(ctx, { scale: size * tween(t - end, 1, 1.2, 320, ease.out) }, () => {
        glowCircle(ctx, 0, 0, inside * (0.1 + 0.88 * done), 40, PINK, turning ? 0.4 : 0.2);
        layer(ctx, { turn: ((drift + turn) * Math.PI) / 180 }, () => this.marks(scene, inside * 0.375));
        // above and below, longer and thicker once it's cleared
        const [long, thick] = cleared ? [0.5, 0.044] : [0.31, 0.02];
        for (const wide of [1, -1]) layer(ctx, { scale: wide }, () => arc(ctx, inside / 2, long, -180 * long, thick, "#fff"));
        if (done < 1) for (const wide of [1, -1]) layer(ctx, { wide }, () => this.bar(scene, done));
      });
    }
    if (middle > 0) {
      const across = turning ? 40 : 80;
      layer(ctx, { scale: middle }, () => {
        ring(ctx, 0, 0, across * 0.8, 10, "#fff");
        ring(ctx, 0, 0, across, 3, "#fff");
      });
    }
    spinnerSpeed(scene, look, [74, 28], [100, 16]);
  }

  private marks({ ctx }: Scene, away: number): void {
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 2;
    for (let i = 0; i < SPINNER_MARKS; i++) {
      const turn = (i / SPINNER_MARKS) * Math.PI * 2;
      layer(ctx, { x: Math.sin(turn) * away, y: Math.cos(turn) * away, turn: -turn - Math.PI * (2 / 3) }, () => {
        glowBox(ctx, -14.5, -2, 29, 4, 2.5, 30, WHITE, 0.2, { stroke: 2 });
        box(ctx, 29, 4, 2.5);
        ctx.stroke();
      });
    }
  }

  /** One of the two at the sides, which fill up. */
  private bar({ ctx }: Scene, done: number): void {
    const fill = (part: number, colour: string): void => arc(ctx, SPINNER_SIZE / 2, part, 90 - part * 180, 0.12, colour);
    fill(BAR, "rgba(255,255,255,.25)");
    ctx.shadowColor = css(CYAN, 180 / 255);
    ctx.shadowBlur = 25 * pixelsPer(ctx);
    fill(BAR * done, "#fff");
  }

  followPoint({ ctx }: Scene): void {
    const shaded = downwards(ctx, 0, 8, PINK, DARK_PINK);
    layer(ctx, { add: true }, () => {
      layer(ctx, { alpha: 0.2 }, () => drawGlyph(ctx, ARROW.wide, 8, shaded, -2));
      drawGlyph(ctx, ARROW.wide, 8, shaded, 2);
    });
  }

  result(scene: Scene, { result, since, seed }: ResultPiece): void {
    // the pro version only says what went wrong
    if (this.pro && result === GREAT) return;
    const { ctx } = scene;
    const name = (): void => resultName(scene, result, 400, 10);
    layer(ctx, { alpha: 1 - share(since, 800), add: true }, () => {
      if (isMiss(result)) return falling(scene, since, name);
      layer(ctx, { alpha: tween(since, 0, 1, 300, ease.outQuint), scale: tween(since, 1, 1.2, 1800, ease.outQuint) }, name);
      layer(ctx, { alpha: tween(since, 1, 0, 1000, ease.outQuint) }, () => sparks(scene, resultColour(result), ...(SPARKS[result] ?? FEW_SPARKS), since, seed));
    });
  }

  trail(scene: Scene, parts: readonly TrailPart[]): void {
    layer(scene.ctx, { alpha: 0.8 }, () => drawTrail(scene, parts, this.pictures.trail, TRAIL * 0.8, 4));
  }

  cursor({ ctx }: Scene, look: CursorLook): void {
    layer(ctx, { scale: cursorScale(look) }, () => {
      layer(ctx, { alpha: 0.4 }, () => disc(ctx, 0, 0, CURSOR, css(darken(PINK, 0.6))));
      ring(ctx, 0, 0, CURSOR, 6, downwards(ctx, 0, CURSOR, PINK, DARK_PINK));
      ring(ctx, 0, 0, CURSOR, 2, "rgba(255,255,255,.8)");
    });
    glowCircle(ctx, 0, 0, CURSOR * 0.2, 20, CYAN, 100 / 255);
    disc(ctx, 0, 0, CURSOR * 0.2, "#fff");
  }
}

/** Rings that fly away from the middle, small ones and then larger ones. */
function sparks({ ctx }: Scene, colour: Colour, count: number, far: number, since: number, seed: number): void {
  const random = chance(seed);
  ctx.strokeStyle = css(colour);
  ctx.lineWidth = 4;
  for (let i = 0; i < count; i++) {
    const direction = random() * Math.PI * 2;
    const away = (far * (1 + random())) / 2;
    const at = tween(since, away * 0.6, away, 600, ease.outQuint);
    ctx.beginPath();
    ctx.arc(Math.cos(direction) * at, Math.sin(direction) * at, i < 4 ? 2.5 : 5, 0, Math.PI * 2);
    ctx.stroke();
  }
}
