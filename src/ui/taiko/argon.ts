/* argon.ts: osu!lazer's argon skins on the osu!taiko playfield. Their sizes, colours and timing are
 * lazer's (MIT, ppy Pty Ltd). */
import { GREAT, MISS } from "../../lib/replay";
import { drawAsterisk } from "../decor";
import { glowCircle } from "../glow";
import { box, type Canvas, type Colour, css, disc, downwards, hex, layer, ring, text } from "../paint";
import { RESULT_LOOK } from "../results";
import { chance, ease, share, tween } from "../tween";
import { DRUM, type Key, NOTE, STRIP, STRONG } from "./chart";
import type { HitLook, NoteLook, RollLook, Scene, SwellLook, TickLook } from "./skin";
import { beatFlash, drumLight, fallDown, popTick, TrianglesSkin } from "./triangles";

type Shades = [from: Colour, to: Colour];
const CENTRE: Shades = [hex("#f10000"), hex("#a70000")];
const RIM: Shades = [hex("#00a1f1"), hex("#006fa7")];
const ROLL: Shades = [hex("#f1a100"), hex("#a76f00")];
const SWELL: Shades = [hex("#f0c900"), hex("#a78b00")];

/** what's lit, on the drum and at the target */
interface Light {
  shades: Shades;
  glow: Colour;
  /** how strong that is on the drum */
  strength: number;
}
const RIM_LIGHT: Light = { shades: [hex("#e3f8ff"), hex("#c6f5ff")], glow: hex("#7ed7fd"), strength: 0.66 };
const CENTRE_LIGHT: Light = { shades: [hex("#ffe3ec"), hex("#ffc6d3")], glow: hex("#ff93c7"), strength: 1 };

/** what's inside a note, and how much of the drum is its rim */
const SYMBOL = 20 / 70;
const DRUM_RIM = 0.3;
/** how strong a burst is and how long it takes to go, ms */
const BURST = { great: { alpha: 1, goes: 450 }, ok: { alpha: 0.2, goes: 200 } };

function across(ctx: Canvas, size: number, [from, to]: Shades): CanvasGradient {
  const fill = ctx.createLinearGradient(-size / 2, 0, size / 2, 0);
  fill.addColorStop(0, css(from));
  fill.addColorStop(1, css(to));
  return fill;
}

export class ArgonSkin extends TrianglesSkin {
  /** `pro`: great hits don't get a word */
  constructor(private readonly pro = false) {
    super();
  }

  override stage(scene: Scene): void {
    const { ctx, width } = scene;
    ctx.fillStyle = "rgba(0,0,0,.7)";
    ctx.fillRect(0, 0, width, STRIP);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, DRUM, STRIP);
    layer(ctx, { x: DRUM / 2, y: DRUM / 2, scale: 0.9 }, () => this.drawDrum(scene));
  }

  protected override drawDrum(scene: Scene): void {
    const { ctx } = scene;
    const centreSize = DRUM * (1 - DRUM_RIM);
    const half = (side: -1 | 1, rim: Key, centre: Key): void =>
      layer(ctx, {}, () => {
        // each half's light stays on its side
        ctx.beginPath();
        ctx.rect(side < 0 ? -DRUM * 2 : 0, -DRUM, DRUM * 2, DRUM * 2);
        ctx.clip();
        const part = (key: Key, size: number, grey: string, { shades, glow, strength }: Light): void => {
          disc(ctx, 0, 0, size, grey);
          layer(ctx, { alpha: drumLight(scene, key, 750) }, () => {
            glowCircle(ctx, 0, 0, size, 50, glow, strength);
            disc(ctx, 0, 0, size, across(ctx, size, shades));
          });
        };
        part(rim, DRUM, "#333", RIM_LIGHT);
        part(centre, centreSize, "#404040", CENTRE_LIGHT);
      });
    half(-1, "leftRim", "leftCentre");
    half(1, "rightRim", "rightCentre");
    // the line between them
    ctx.beginPath();
    ctx.arc(0, 0, DRUM / 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = "#262626";
    ctx.fillRect(-3, -DRUM / 2, 6, DRUM);
    ctx.fillStyle = "#303030";
    ctx.fillRect(-3, -centreSize / 2, 6, centreSize);
  }

  override target({ ctx }: Scene): void {
    ctx.beginPath();
    ctx.rect(-STRIP / 2, -STRIP / 2, STRIP, STRIP);
    ctx.clip();
    const line = STRIP * (1 - NOTE * STRONG);
    for (const side of [-1, 1]) {
      layer(ctx, { y: side * (STRIP / 2 + 4 - line / 2) }, () => {
        box(ctx, 4, line, 2);
        ctx.fillStyle = "#fff";
        ctx.fill();
      });
    }
    layer(ctx, { alpha: 0.1, add: true }, () => {
      for (const size of [1, 0.85]) disc(ctx, 0, 0, STRIP * NOTE * size, "#fff");
    });
  }

  override bar({ ctx }: Scene, major: boolean): void {
    if (!major) ctx.globalAlpha *= 0.5;
    ctx.fillStyle = "#fff";
    ctx.fillRect(-1, 0, 2, STRIP);
    if (!major) return;
    // it goes on a little beyond the strip, fainter and fainter
    layer(ctx, { alpha: 0.3, add: true }, () => {
      for (const [end, edge] of [[-10, 0], [STRIP + 10, STRIP]]) {
        const fill = ctx.createLinearGradient(0, end, 0, edge);
        fill.addColorStop(0, "rgba(255,255,255,0)");
        fill.addColorStop(1, "#fff");
        ctx.fillStyle = fill;
        ctx.fillRect(-1, Math.min(end, edge), 2, 10);
      }
    });
  }

  // ── what was hit ─────────────────────────────────────────────────────────

  override burst({ ctx }: Scene, { result, since, rim, both }: HitLook): void {
    if (result === MISS) return;
    const { alpha, goes } = BURST[result === GREAT ? "great" : "ok"];
    const { shades, glow } = rim ? RIM_LIGHT : CENTRE_LIGHT;
    const size = STRIP * NOTE;
    const outside = both === undefined ? size : tween(both, size, size * STRONG, 500, ease.outQuint);
    layer(ctx, { alpha: since < 30 ? tween(since, 0, alpha, 30, ease.in) : tween(since - 30, alpha, 0, goes, ease.outQuint) }, () => {
      disc(ctx, 0, 0, outside, across(ctx, outside, shades));
      glowCircle(ctx, 0, 0, size * 0.85, 45, glow, 0.5);
      disc(ctx, 0, 0, size * 0.85, "#fff");
    });
  }

  override verdict({ ctx }: Scene, { result, since, seed }: HitLook): void {
    if (this.pro && result === GREAT) return;
    const { name, colour } = RESULT_LOOK[result];
    const word = (): void => text(ctx, name.toUpperCase(), 5, 0, 20, 400, colour, 10);
    const alpha = 1 - ease.outQuint(share(since, 800));
    ctx.globalCompositeOperation = "lighter";
    if (result === MISS) {
      fallDown(ctx, since, alpha, word);
      return;
    }
    layer(ctx, { y: STRIP * tween(since, -0.6, -1, 800, ease.outQuint), scale: tween(since, 1, 1.4, 800, ease.outQuint), alpha }, word);
    // small rings fly away from the target, and for great hits large ones too
    const random = chance(seed);
    const [sizes, far] = result === GREAT ? [[9, 9, 9, 9, 14, 14, 14, 14], 58] : [[9, 9, 9, 9], 58 * 0.6];
    layer(ctx, { alpha: alpha * (1 - ease.outQuint(share(since, 1000))) }, () => {
      for (const size of sizes) {
        const turn = random() * 360;
        const goal = (far / 2) * (1 + random());
        const away = tween(since, goal * 0.6, goal, 600, ease.outQuint);
        ring(ctx, Math.cos(turn) * away, Math.sin(turn) * away, size, 4, colour);
      }
    });
  }

  // ── what's to hit ────────────────────────────────────────────────────────

  override note(scene: Scene, { size, rim, hit }: NoteLook): void {
    drawPill(scene, size, size, rim ? RIM : CENTRE, hit, () => drawAngle(scene.ctx, size * SYMBOL));
  }

  override roll(scene: Scene, { size, length }: RollLook): void {
    layer(scene.ctx, { x: length / 2 }, () => drawPill(scene, length + size, size, ROLL));
  }

  override tick({ ctx }: Scene, look: TickLook): void {
    const size = (look.size * SYMBOL) / NOTE;
    popTick(ctx, look, () => (look.first ? disc(ctx, 0, 0, size, "#fff") : drawAngle(ctx, size)));
  }

  protected override swellNote(scene: Scene, { size }: SwellLook, turn: number): void {
    const { ctx } = scene;
    drawPill(scene, size, size, SWELL, undefined, () => layer(ctx, { turn, wide: 0.8 }, () => drawAsterisk(ctx, size * SYMBOL)));
  }
}

/** Dark inside a wide and a narrow border, with a symbol in the middle. */
function drawPill(scene: Scene, width: number, height: number, [top, bottom]: Shades, hit?: number, symbol?: () => void): void {
  const { ctx } = scene;
  box(ctx, width, height, height / 2);
  ctx.fillStyle = "rgba(0,0,0,.745)";
  ctx.fill();
  const stroke = downwards(ctx, 0, height, top, bottom);
  for (const [thick, alpha] of [[(height * 20) / 70, 0.5], [(height * 5) / 70, 1]]) {
    layer(ctx, { alpha }, () => {
      box(ctx, width - thick, height - thick, height / 2);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = thick;
      ctx.stroke();
    });
  }
  symbol?.();
  const flash = hit === undefined ? beatFlash(scene) : 0.9 * (1 - ease.outQuint(share(hit, 500)));
  layer(ctx, { alpha: flash, add: true }, () => {
    box(ctx, width, height, height / 2);
    ctx.fillStyle = "#fff";
    ctx.fill();
  });
}

/** An angle that points to the left. */
function drawAngle(ctx: Canvas, size: number): void {
  const [x, y] = [size * 0.176, size * 0.36];
  Object.assign(ctx, { strokeStyle: "#fff", lineCap: "round", lineJoin: "round", lineWidth: size * 0.18 });
  ctx.beginPath();
  ctx.moveTo(x, -y);
  ctx.lineTo(-x, 0);
  ctx.lineTo(x, y);
  ctx.stroke();
}
