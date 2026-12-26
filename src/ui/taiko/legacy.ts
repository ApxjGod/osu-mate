/* legacy.ts: osu!stable's skins on the osu!taiko playfield, drawn the way osu!lazer does it (MIT, ppy Pty
 * Ltd). What a skin doesn't have comes from lazer's classic one. */
import { GREAT, MISS, OK, type Result } from "../../lib/replay";
import { STABLE_SCALE } from "../../lib/skin/ini";
import type { LoadedSkin } from "../../lib/skin/skins";
import { type Anim, type FileSource, frameAt, preload, TextureChain, type TexRef } from "../../lib/skin/textures";
import { firstAfter } from "../../lib/sorted";
import { blend, type Canvas, type Colour, fromBytes, layer, sizeOf, sprite, stretch } from "../paint";
import { wrap } from "../rhythm";
import { ease, share, tween } from "../tween";
import { DRUM, type Key, MIDDLE, STRIP } from "./chart";
import type { HitLook, NoteLook, RollLook, Scene, SwellLook, TaikoSkin, TickLook } from "./skin";
import { HOT_ROLL, popTick, ROLL } from "./triangles";

const CENTRE = fromBytes([235, 69, 44]);
const RIM = fromBytes([67, 142, 172]);
const KIAI = fromBytes([255, 228, 0]);

/** the target is this much smaller than its pictures */
const TARGET = 0.8;
/** a note's picture is this large at its usual size, and can't be larger than the other */
const PICTURE = 128;
const LARGEST: [number, number] = [160, 160];
/** a swell is played off to the side of the target */
const SWELL_AT = { x: 250, y: 100 };

const PICTURES = [
  "taiko-slider",
  "taiko-bar-right",
  "taiko-bar-right-glow",
  "taiko-bar-left",
  "taiko-drum-inner",
  "taiko-drum-outer",
  "taiko-glow",
  "approachcircle",
  "taikobigcircle",
  "taiko-barline",
  "taiko-roll-middle",
  "taiko-roll-end",
  "sliderscorepoint",
  "spinner-warning",
  "spinner-circle",
  "spinner-approachcircle",
  "spinner-osu",
] as const;
type Name = (typeof PICTURES)[number];

const HITS: Partial<Record<Result, string>> = { [GREAT]: "taiko-hit300", [OK]: "taiko-hit100", [MISS]: "taiko-hit0" };

/** Where a press lights the drum, in osu!stable's pixels: from its left, or its middle on the right side. */
interface DrumPart {
  key: Key;
  picture: "taiko-drum-inner" | "taiko-drum-outer";
  mirrored: boolean;
  at: [x: number, y: number];
  /** for skins before version 2.1 */
  oldAt: [x: number, y: number];
}
const DRUM_PARTS: readonly DrumPart[] = [
  { key: "leftRim", picture: "taiko-drum-outer", mirrored: true, at: [0, 0], oldAt: [8, 23] },
  { key: "leftCentre", picture: "taiko-drum-inner", mirrored: false, at: [0, 0], oldAt: [18, 31] },
  { key: "rightRim", picture: "taiko-drum-outer", mirrored: false, at: [56, 0], oldAt: [53, 23] },
  { key: "rightCentre", picture: "taiko-drum-inner", mirrored: true, at: [56, 0], oldAt: [54, 31] },
];

/** the mascot: its pictures for each mood, how large it is and where it stands */
type Mood = "idle" | "kiai" | "fail" | "clear";
const MASCOT = 0.6;
const MASCOT_STANDS = STRIP * 0.2;
/** it cheers through these of its pictures, one every 100 ms */
const CHEER = [0, 1, 2, 3, 4, 5, 6, 5, 6, 5, 4, 3, 2, 1, 0];
const CHEER_FRAME = 100;

interface Circle {
  inside: Anim | null;
  over: Anim | null;
}

export class LegacySkin implements TaikoSkin {
  private readonly pictures: Record<Name, TexRef | null>;
  private readonly small: Circle;
  private readonly big: Circle;
  /** `both`: once a strong note's second key came */
  private readonly hits = new Map<Result, { one: Anim; both: Anim | null }>();
  private readonly mascot: Record<Mood, TexRef[]>;
  private readonly digits: (TexRef | null)[];
  private readonly overlap: number;
  private readonly modern: boolean;

  private constructor({ chain: sources, own }: LoadedSkin) {
    const chain = new TextureChain(sources);
    const animation = (name: string, moving = true): Anim | null => chain.animation(name, moving, false);
    this.pictures = Object.fromEntries(PICTURES.map((name) => [name, chain.texture(name)])) as Record<Name, TexRef | null>;
    this.small = { inside: animation("taikohitcircle", false), over: animation("taikohitcircleoverlay") };
    this.big = { inside: animation("taikobigcircle", false) ?? this.small.inside, over: animation("taikobigcircleoverlay") ?? this.small.over };
    for (const [result, name] of Object.entries(HITS)) {
      const one = animation(name);
      if (one) this.hits.set(Number(result) as Result, { one, both: Number(result) === MISS ? null : animation(`${name}k`) });
    }
    this.mascot = { idle: pictures(sources, "idle"), kiai: pictures(sources, "kiai"), fail: pictures(sources, "fail"), clear: pictures(sources, "clear", CHEER) };
    const setting = (name: string): string | undefined => own?.ini?.config.get(name);
    const font = setting("ScorePrefix") ?? "score";
    this.digits = Array.from({ length: 10 }, (_, digit) => chain.texture(`${font}-${digit}`));
    this.overlap = Number.parseFloat(setting("ScoreOverlap") ?? "0") || 0;
    this.modern = (own?.version ?? 2.7) >= 2.1;
  }

  static async load(skin: LoadedSkin): Promise<LegacySkin> {
    const made = new LegacySkin(skin);
    const { small, big, hits, mascot } = made;
    await preload([
      ...Object.values(made.pictures),
      ...[small, big].flatMap(({ inside, over }) => [inside, over]),
      ...[...hits.values()].flatMap(({ one, both }) => [one, both]),
      ...Object.values(mascot).flat(),
      ...made.digits,
    ]);
    return made;
  }

  // ── what's always there ──────────────────────────────────────────────────

  stage(scene: Scene): void {
    const { ctx, t, rate, width, chart } = scene;
    this.scroller(scene);
    const stretched = (name: Name, alpha = 1): void => layer(ctx, { alpha }, () => stretch(ctx, this.pictures[name], 0, 0, width, STRIP));
    stretched("taiko-bar-right");
    stretched("taiko-bar-right-glow", chart.rhythm.kiaiLight(t, 200 * rate, 200 * rate));

    sprite(ctx, this.pictures["taiko-bar-left"], 0, 0, { origin: 0 });
    layer(ctx, {}, () => {
      ctx.beginPath();
      ctx.rect(0, 0, DRUM, STRIP);
      ctx.clip();
      for (const { key, picture, mirrored, at, oldAt } of DRUM_PARTS) {
        const [x, y] = (this.modern ? at : oldAt).map((v) => v * STABLE_SCALE);
        const across = mirrored ? (sizeOf(this.pictures[picture])?.[0] ?? 0) : 0;
        layer(ctx, { x: x + across, y, wide: mirrored ? -1 : 1, alpha: drumLight(scene, key) }, () => sprite(ctx, this.pictures[picture], 0, 0, { origin: 0 }));
      }
    });
    this.drawMascot(scene);
  }

  /** A band of pictures above the strip that moves to the left. */
  private scroller({ ctx, t, above, high, width }: Scene): void {
    const size = sizeOf(this.pictures["taiko-slider"]);
    if (!size) return;
    const height = above + STRIP / 20;
    const across = (size[0] / size[1]) * height;
    for (let x = -wrap((t * 0.1 * high) / 768, across); x < width; x += across) stretch(ctx, this.pictures["taiko-slider"], x, -above, across, height);
  }

  private drawMascot({ ctx, t, rate, chart }: Scene): void {
    const { cheers, rhythm, combo } = chart;
    const cheered = (t - cheers[firstAfter(cheers, t) - 1]) / rate;
    let picture: TexRef | undefined = this.mascot.clear[Math.floor(cheered / CHEER_FRAME)];
    if (!picture) {
      const failed = combo.at(t) === 0 && combo.times[0] <= t;
      const mood = ([failed && "fail", rhythm.isKiai(t) && "kiai"] as const).find((one) => one && this.mascot[one].length) || "idle";
      const frames = this.mascot[mood];
      picture = frames[wrap(rhythm.beat(t)?.index ?? 0, frames.length || 1)];
    }
    const size = sizeOf(picture);
    if (size) sprite(ctx, picture, (size[0] * MASCOT) / 2, MASCOT_STANDS - (size[1] * MASCOT) / 2, { scale: MASCOT });
  }

  glow({ ctx, t, rate, chart: { rhythm, hits } }: Scene): void {
    const last = hits[firstAfter(hits, t) - 1];
    // it jumps a little with every note in kiai
    const jump = rhythm.isKiai(last) ? tween((t - last) / rate, 0.15, 0, 80, ease.out) : 0;
    layer(ctx, { alpha: rhythm.kiaiLight(t, 100 * rate, 600 * rate) }, () => sprite(ctx, this.pictures["taiko-glow"], 0, 0, { scale: TARGET + jump, tint: KIAI }));
  }

  target({ ctx }: Scene): void {
    layer(ctx, { alpha: 0.47 }, () => sprite(ctx, this.pictures.approachcircle, 0, 0, { scale: TARGET + 0.03 }));
    layer(ctx, { alpha: 0.22 }, () => sprite(ctx, this.pictures.taikobigcircle, 0, 0, { scale: TARGET }));
  }

  bar({ ctx }: Scene): void {
    const size = sizeOf(this.pictures["taiko-barline"]);
    if (size) sprite(ctx, this.pictures["taiko-barline"], 0, MIDDLE, { scale: Math.max(2 / size[0], (STRIP * 0.88) / size[1]) });
  }

  burst({ ctx }: Scene, { result, since, both }: HitLook): void {
    const look = this.hits.get(result);
    if (!look) return;
    const still = look.one.frames.length < 2;
    const scale = still ? pop(since) : 1;
    const strong = look.both && both !== undefined ? ease.outQuint(share(both, 50)) : 0;
    layer(ctx, { alpha: since < 120 ? since / 120 : 1 - share(since - 120, 180) }, () => {
      for (const [picture, alpha] of [[look.one, 1 - strong], [look.both, strong]] as const) {
        if (picture) layer(ctx, { alpha }, () => sprite(ctx, frameAt(picture, since), 0, 0, { scale }));
      }
    });
  }

  // ── what's to hit ────────────────────────────────────────────────────────

  note(scene: Scene, { size, strong, rim, time }: NoteLook): void {
    this.circle(scene, size, strong, rim ? RIM : CENTRE, time);
  }

  roll(scene: Scene, { size, length, heat, strong, time }: RollLook): void {
    const { ctx } = scene;
    const colour = blend(ROLL, HOT_ROLL, heat);
    const end = sizeOf(this.pictures["taiko-roll-end"]);
    if (length > 0) stretch(ctx, this.pictures["taiko-roll-middle"], 0, -size / 2, length, size, colour);
    if (end) stretch(ctx, this.pictures["taiko-roll-end"], length, -size / 2, (end[0] / end[1]) * size, size, colour);
    this.circle(scene, size, strong, colour, time);
  }

  tick({ ctx }: Scene, look: TickLook): void {
    popTick(ctx, look, () => sprite(ctx, this.pictures.sliderscorepoint));
  }

  swell(scene: Scene, { begun, hits, needed, lasts, over, cleared }: SwellLook): void {
    const { ctx, rate } = scene;
    // a sign on its way from the target to where the swell is
    const gone = share(begun, 200);
    layer(ctx, { x: SWELL_AT.x * gone, y: SWELL_AT.y * gone, scale: tween(begun, 1, 3, 200, ease.out), alpha: 1 - gone }, () => sprite(ctx, this.pictures["spinner-warning"]));
    if (begun < 0) return;
    const goes = ease.out(share(over ?? 0, 300));
    layer(ctx, SWELL_AT, () => {
      layer(ctx, { alpha: share(begun, 200) * (1 - goes) }, () => {
        const turn = hits.reduce((sum, since) => sum + Math.PI * (1 - 2 ** (-since / 130)), 0);
        const scale = Math.min(0.94, hits.reduce((sum, since) => sum + 0.02 * 2 ** (-since / 120), 0.8)) + goes * 0.05;
        layer(ctx, { turn, scale }, () => sprite(ctx, this.pictures["spinner-circle"]));
        const left = 1 - share(begun, Math.max(1, lasts / rate));
        layer(ctx, { alpha: 0.8 }, () => sprite(ctx, this.pictures["spinner-approachcircle"], 0, 0, { scale: 1.488 * left }));
        const more = Math.max(0, needed - hits.length);
        layer(ctx, { y: 130, scale: 1.6 - 0.6 * (more / Math.max(1, needed)) }, () => this.number(ctx, more));
      });
      if (!cleared || over === undefined) return;
      const up = tween(over, 0, 144, 240, ease.out);
      layer(ctx, { y: -40 - up, scale: tween(over, 0.4, 1, 240, ease.out), alpha: 1 - share(over - 360, 300) }, () => sprite(ctx, this.pictures["spinner-osu"]));
    });
  }

  /** A note's two pictures: one in its colour, which lights up in kiai, and one on top that moves with the
   * beat once the combo is large. */
  private circle(scene: Scene, size: number, strong: boolean, tint: Colour, time: number): void {
    const { ctx, t, chart } = scene;
    const { inside, over } = strong ? this.big : this.small;
    const look = { scale: size / PICTURE, max: LARGEST };
    const colour = (): boolean => sprite(ctx, inside?.frames[0], 0, 0, { ...look, tint });
    colour();
    const beat = chart.rhythm.beat(t);
    if (beat && chart.rhythm.isKiai(beat.time)) {
      layer(ctx, { alpha: 0.3 * (1 - ease.outSine(share(t - beat.time, Math.max(80, beat.length - 80)))), add: true }, colour);
    }
    if (over) sprite(ctx, over.frames[Math.min(this.overFrame(scene, time), over.frames.length - 1)], 0, 0, look);
  }

  private overFrame({ t, chart }: Scene, time: number): number {
    const combo = chart.combo.at(t);
    const beat = combo >= 50 ? chart.rhythm.beat(time) : null;
    if (!beat) return 0;
    const each = combo >= 150 ? beat.length / 2 : beat.length;
    const since = Math.abs(t - (beat.time - beat.index * beat.length));
    return since % (each * 2) < each ? 1 : 0;
  }

  /** In the skin's own digits, if it has all it takes. */
  private number(ctx: Canvas, value: number): void {
    const digits = [...String(value)].map((digit) => this.digits[Number(digit)]);
    const widths = digits.map((digit) => sizeOf(digit)?.[0]);
    if (widths.includes(undefined)) return;
    let x = widths.reduce<number>((sum, width) => sum + width! - this.overlap, this.overlap) / -2;
    const height = Math.max(...digits.map((digit) => sizeOf(digit)![1]));
    for (const digit of digits) {
      const [width, own] = sizeOf(digit)!;
      sprite(ctx, digit, x + width / 2, (own - height) / 2);
      x += width - this.overlap;
    }
  }
}

/** The mascot's pictures for a mood, all from the first skin that has any. */
function pictures(sources: readonly FileSource[], mood: Mood, order?: readonly number[]): TexRef[] {
  const name = `pippidon${mood}`;
  for (const source of sources) {
    const all: TexRef[] = [];
    for (let next = source.texture(`${name}0`) ?? source.texture(name); next; next = source.texture(`${name}${all.length}`)) all.push(next);
    if (!all.length) continue;
    if (!order) return all;
    const missing = order.findIndex((i) => !all[i]);
    return order.slice(0, missing < 0 ? undefined : missing).map((i) => all[i]);
  }
  return [];
}

/** The size of a burst that's a single picture. */
function pop(since: number): number {
  if (since < 96) return tween(since, 0.6, 1.1, 96);
  return since < 144 ? tween(since - 96, 1.1, 0.9, 48) : tween(since - 144, 0.9, 1, 24);
}

/** How lit a part of the drum is: on fast, on for a moment, off fast. */
function drumLight({ chart, t, rate }: Scene, key: Key): number {
  const presses = chart.presses[key];
  const last = firstAfter(presses, t) - 1;
  let light = 0;
  for (let i = Math.max(0, last - 2); i <= last; i++) {
    const ms = ((i < last ? presses[i + 1] : t) - presses[i]) / rate;
    light = ms < 100 ? tween(ms, light, 1, 80 * (1 - light), ease.out) : 1 - share(ms - 100, 50);
  }
  return light;
}
