/* argon.ts: osu!lazer's argon skin on the osu!catch playfield. Its sizes, colours and timing are lazer's
 * (MIT, ppy Pty Ltd). */
import { firstOut } from "../keep";
import { ARGON_COLOURS } from "../osu/argon";
import { blend, box, type Canvas, type Colour, css, disc, layer, RED, ring, WHITE } from "../paint";
import { chance, clamp, ease, share, tween } from "../tween";
import { CATCHER, PLATE, RADIUS } from "./chart";
import type { BurstLook, CatcherLook, CatchSkin, PieceLook, Scene } from "./skin";

const SIZE = RADIUS * 2;

// ── blobs ────────────────────────────────────────────────────────────────────

/** Fruits are rings that aren't quite round. */
interface Blob {
  seed: number;
  size: number;
  /** how thick the ring is, times its radius */
  thick: number;
  /** radians */
  turn: number;
  colour: Colour;
  alpha: number;
}

const POINTS = 72;
/** a blob's edge comes in by at most this much */
const UNEVEN = 0.3;
const KEPT = 600;
const outlines = new Map<string, Path2D>();

/** The ring between a wavy edge and the same one further in, 1 wide. */
function outline(seed: number, thick: number): Path2D {
  const random = chance(seed);
  const waves = [1, 2, 3].map((count) => ({ count: count + Math.floor(random() * 2), start: random() * Math.PI * 2, strength: 1 / (count + 0.5) }));
  const all = waves.reduce((sum, { strength }) => sum + strength, 0);
  const points = Array.from({ length: POINTS }, (_, i): [number, number] => {
    const angle = (i / POINTS) * Math.PI * 2;
    const wave = waves.reduce((sum, { count, start, strength }) => sum + strength * (0.5 + 0.5 * Math.sin(angle * count * 1.5 + start)), 0);
    const radius = 0.5 * (1 - (UNEVEN * wave) / all);
    return [Math.cos(angle) * radius, Math.sin(angle) * radius];
  });
  const path = new Path2D();
  for (const scale of [1, 1 - thick]) {
    path.moveTo(points[0][0] * scale, points[0][1] * scale);
    for (const [x, y] of points.slice(1)) path.lineTo(x * scale, y * scale);
    path.closePath();
  }
  return path;
}

function drawBlob(ctx: Canvas, { seed, size, thick, turn, colour, alpha }: Blob): void {
  layer(ctx, { turn, scale: size }, () => {
    ctx.fillStyle = css(colour, alpha);
    ctx.fill(firstOut(outlines, `${seed}|${thick}`, KEPT, () => outline(seed, thick)), "evenodd");
  });
}

// ── the skin ─────────────────────────────────────────────────────────────────

export class ArgonSkin implements CatchSkin {
  readonly colours = ARGON_COLOURS;
  readonly hyper = RED;
  readonly hyperStart = RED;

  piece({ ctx }: Scene, look: PieceLook): void {
    const { id, kind, colour, hyper } = look;
    const random = chance(id + 1);
    const seeds = [0, 0, 0].map(() => Math.floor(random() * 1e9));
    const speed = 0.2 + random() * 0.8;
    const way = random() < 0.5 ? -1 : 1;
    const turned = (Math.max(0, look.since) * speed * Math.PI) / 180;
    layer(ctx, { add: true }, () => {
      disc(ctx, 0, 0, 20, "#fff");
      const blob = (which: number, size: number, thick: number, alpha: number, turn: number, tint = colour): void =>
        drawBlob(ctx, { seed: seeds[which], size: SIZE * size, thick, alpha, turn, colour: tint });
      if (kind === "droplet" || kind === "tiny") {
        blob(0, 0.7, 0.5, 0.15, -turned * 0.4);
        blob(1, 0.49, 0.4, 0.5, -turned * 0.2);
        if (hyper) blob(0, 0.7, 0.5, 0.15, 0, RED);
        return;
      }
      // the outermost one stands still, the others turn against each other
      blob(0, 1.1, 0.5, 0.15, 0);
      blob(1, 1, 0.2, 0.5, turned * way * 0.04);
      blob(2, 1, 0.05, 1, turned * way * -0.08);
      if (hyper) blob(0, 1.15, 0.08, 1, 0, RED);
      if (kind === "banana") drawFlare(ctx, look);
    });
  }

  catcher({ ctx }: Scene, { colour }: CatcherLook): void {
    ctx.fillStyle = css(colour);
    const bar = (x: number, width: number, height: number): void =>
      layer(ctx, { x }, () => {
        box(ctx, width, height, height / 2);
        ctx.fill();
      });
    bar(0, CATCHER * PLATE, 10);
    // and a short one at each end
    const end = (CATCHER * (1 - PLATE)) / 2;
    for (const side of [-1, 1]) bar((side * (CATCHER - end)) / 2, end, 4);
    // from there a faint line to the edge of the screen
    layer(ctx, { alpha: 0.25 }, () => {
      const line = CATCHER * 20;
      for (const from of [-CATCHER / 2 - line, CATCHER / 2]) ctx.fillRect(from, -0.9, line, 1.8);
    });
  }

  burst({ ctx }: Scene, { x, scale, since, colour, droplet, combo }: BurstLook): void {
    layer(ctx, { x, scale, alpha: 1 - since / 400 }, () => {
      const light = ctx.createRadialGradient(0, -10, 0, 0, -10, 60);
      const pale = blend(colour, WHITE, 0.2);
      for (const [at, alpha] of [[0, 0.9], [0.3, 0.35], [1, 0]]) light.addColorStop(at, css(pale, alpha));
      ctx.fillStyle = light;
      ctx.fillRect(-60, -70, 120, 120);
      if (droplet) return;
      // a beam that goes up further the higher the combo is
      const goal = 400 * clamp(combo / 200, 0.35, 1.125);
      const height = since < 200 ? tween(since, 20, goal, 200, ease.outQuint) : tween(since - 200, goal, 20, 600, ease.in);
      const soft = 15;
      const half = 1.1 + soft;
      const beam = ctx.createLinearGradient(-half, 0, half, 0);
      for (const [at, alpha] of [[0, 0], [0.5, 1], [1, 0]]) beam.addColorStop(at, css(colour, alpha));
      ctx.fillStyle = beam;
      ctx.translate(0, -height / 2);
      box(ctx, half * 2, height + soft * 2, soft);
      ctx.fill();
    });
  }
}

/** Light on a banana, like in a camera's lens: always level, and gone before it's caught. */
function drawFlare(ctx: Canvas, { since, falls, turn, size }: PieceLook): void {
  layer(ctx, { alpha: 1 - ease.outQuint(share(since - falls * 0.3, falls / 2)) }, () => {
    layer(ctx, { turn: -turn, wide: 0.4 + 0.6 / Math.max(0.01, size) }, () => {
      ctx.fillStyle = "rgba(255,255,255,.4)";
      ctx.beginPath();
      ctx.ellipse(0, 0, 100, 4, 0, 0, Math.PI * 2);
      ctx.fill();
      const half = SIZE * 1.6;
      const line = ctx.createLinearGradient(-half, 0, half, 0);
      for (const [at, alpha] of [[0, 0], [0.5, 0.8], [1, 0]]) line.addColorStop(at, `rgba(255,255,255,${alpha})`);
      ctx.fillStyle = line;
      ctx.fillRect(-half, -1, half * 2, 2);
    });
    const [inside, outside] = [SIZE * 0.6, SIZE * 0.6 + 50];
    const glow = ctx.createRadialGradient(0, 0, inside, 0, 0, outside);
    glow.addColorStop(0, "rgba(255,255,255,.1)");
    glow.addColorStop(1, "rgba(255,255,255,0)");
    disc(ctx, 0, 0, outside * 2, glow);
    ring(ctx, 0, 0, inside * 2, 3, "rgba(255,255,255,.1)");
  });
}
