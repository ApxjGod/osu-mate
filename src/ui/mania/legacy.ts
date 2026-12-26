/* legacy.ts: osu!stable's skins on the osu!mania playfield, drawn the way osu!lazer does it (MIT, ppy Pty
 * Ltd). What a skin doesn't have comes from lazer's classic one. */
import type { Result } from "../../lib/replay";
import { type ManiaLayout, maniaLayout, type Rgba, STABLE_SCALE, STRETCHED } from "../../lib/skin/ini";
import type { LoadedSkin } from "../../lib/skin/skins";
import { type Anim, frameAt, preload, tex, TextureChain, type TexRef } from "../../lib/skin/textures";
import { type Colour, css, fromBytes, layer, sizeOf, sprite, stretch, WHITE, withAlpha } from "../paint";
import { ease, share, tween } from "../tween";
import {
  type Burst,
  eachColumn,
  type HoldLight,
  type HoldLook,
  isMiddle,
  layOut,
  type ManiaSkin,
  type NoteLook,
  type Scene,
  slab,
  type Stage,
  STAGE_HEIGHT,
  upright,
  type Verdict,
  within,
} from "./skin";

/** the lights' pictures are made for a column this wide */
const LIT_WIDTH = 48;
/** how long a key stays down and a column's light goes after a release, real ms */
const KEY_STAYS = 80;
const LIGHT_GOES = 250;
/** a repeated body's picture covers this much from the hold's end down */
const BODY = 32800;

const VERDICTS: Record<Result, [name: string, picture: string]> = {
  0: ["Hit300g", "mania-hit300g"],
  1: ["Hit300", "mania-hit300"],
  2: ["Hit200", "mania-hit200"],
  3: ["Hit100", "mania-hit100"],
  4: ["Hit50", "mania-hit50"],
  5: ["Hit0", "mania-hit0"],
};

interface ColumnParts {
  key: TexRef | null;
  keyDown: TexRef | null;
  note: Anim | null;
  head: Anim | null;
  tail: Anim | null;
  body: Anim | null;
  back: Colour;
  light: Colour;
  /** how much larger its lights are than their pictures */
  hitScale: number;
  holdScale: number;
  /** how thick the lines beside it are */
  left: number;
  right: number;
}

/** Colours that are all see-through are meant not to be. */
const opaque = (colour: Colour): Colour => (colour[3] ? colour : withAlpha(colour, 1));
/** osu!lazer makes some of them see-through twice. */
const faint = (colour: Colour): Colour => withAlpha(colour, colour[3] ** 2);

const frame = (animation: Anim | null, ms: number): TexRef | null => animation && frameAt(animation, ms);

/** Whether a skin has anything of its own for this many keys. */
export function skinsMania({ own }: LoadedSkin, keys: number): boolean {
  const key = own?.ini?.mania.get(keys)?.pictures.get("KeyImage0") ?? "mania-key1";
  return [key, `${key}-0`].some((name) => own?.texture(name));
}

export class LegacySkin implements ManiaSkin {
  readonly stage: Stage;
  private readonly layout: ManiaLayout;
  private readonly columns: ColumnParts[];
  private readonly sides: { left: TexRef | null; right: TexRef | null };
  private readonly hint: TexRef | null;
  private readonly floor: Anim | null;
  private readonly light: Anim | null;
  private readonly hitLight: Anim | null;
  private readonly heldLight: Anim | null;
  private readonly verdicts: Record<Result, Anim | null>;
  private readonly colours: { lines: Colour; line: Colour; bar: Colour };
  private readonly stretched: boolean;
  /** what a note's width is taken for to get its height */
  private readonly noteWidth: number;

  private constructor({ own, chain: sources }: LoadedSkin, keys: number) {
    const layout = own?.ini?.mania.get(keys) ?? maniaLayout(keys);
    const version = own?.version ?? 1;
    const chain = new TextureChain(sources);
    const named = (setting: string, usual: string): string => layout.pictures.get(setting) ?? usual;
    const colour = (setting: string, usual = WHITE): Colour => {
      const set: Rgba | undefined = layout.colours.get(setting);
      return set ? fromBytes(set) : usual;
    };
    this.layout = layout;
    this.stage = { ...layOut(layout.widths, layout.gaps, 0), hit: layout.hit, margin: 0 };
    this.stretched = (layout.body ?? (version < 2.5 ? STRETCHED : null)) === STRETCHED;
    this.noteWidth = layout.noteWidth > 0 ? layout.noteWidth : Math.min(...layout.widths);
    this.colours = { lines: faint(colour("ColourColumnLine")), line: opaque(colour("ColourJudgementLine")), bar: colour("ColourBarline") };

    this.sides = { left: chain.texture(named("StageLeft", "mania-stage-left")), right: chain.texture(named("StageRight", "mania-stage-right")) };
    this.hint = chain.texture(named("StageHint", "mania-stage-hint"));
    this.floor = chain.animation(named("StageBottom", "mania-stage-bottom"), true, true);
    this.light = chain.animation(named("StageLight", "mania-stage-light"), true, true, { frameLength: 1000 / layout.lightRate });
    // a light takes 170 ms in all, but never more than 60 pictures a second
    const lighting = (name: string, looping: boolean): Anim | null => {
      const count = chain.animation(name, true, looping)?.frames.length ?? 0;
      return chain.animation(name, true, looping, { frameLength: count > 1 ? Math.max(1000 / 60, 170 / count) : 0 });
    };
    this.hitLight = lighting(named("LightingN", "lightingN"), false);
    this.heldLight = lighting(named("LightingL", "lightingL"), true);

    // the skin's own come under the name it gave them, the classic ones under the usual one
    const [first, ...others] = sources;
    const word = (from: typeof sources, name: string): Anim | null => new TextureChain(from).animation(name, true, true, { frameLength: 50 });
    this.verdicts = Object.fromEntries(
      Object.entries(VERDICTS).map(([result, [setting, usual]]) => [result, word([first], named(setting, usual)) ?? word(others, usual)]),
    ) as Record<Result, Anim | null>;

    this.columns = layout.widths.map((width, i): ColumnParts => {
      const kind = isMiddle(i, keys) ? "S" : Math.min(i, keys - 1 - i) % 2 ? "2" : "1";
      const picture = (part: string): Anim | null => chain.animation(named(`NoteImage${i}${part}`, `mania-note${kind}${part}`), true, true, part === "L" ? { frameLength: 30 } : {});
      const key = (part: string): TexRef | null => chain.texture(named(`KeyImage${i}${part}`, `mania-key${kind}${part}`));
      const note = picture("");
      const head = picture("H") ?? note;
      const scaled = (made: number): number => (version < 2.5 ? 1 : (made || width) / LIT_WIDTH);
      const lastLine = i === keys - 1 || version >= 2.4;
      return {
        key: key(""),
        keyDown: key("D"),
        note,
        head,
        tail: picture("T") ?? head,
        body: picture("L"),
        back: faint(colour(`Colour${i + 1}`, [0, 0, 0, 1])),
        light: opaque(colour(`ColourLight${i + 1}`)),
        hitScale: scaled(layout.hitLights[i]),
        holdScale: scaled(layout.holdLights[i]),
        left: layout.lines[i],
        right: lastLine ? layout.lines[i + 1] : 0,
      };
    });
  }

  static async load(skin: LoadedSkin, keys: number): Promise<LegacySkin> {
    const made = new LegacySkin(skin, keys);
    const { sides, hint, floor, light, hitLight, heldLight, verdicts, columns } = made;
    const parts = columns.flatMap(({ key, keyDown, note, head, tail, body }) => [key, keyDown, note, head, tail, body]);
    await preload([sides.left, sides.right, hint, floor, light, hitLight, heldLight, ...Object.values(verdicts), ...parts]);
    return made;
  }

  // ── the stage ────────────────────────────────────────────────────────────

  back(scene: Scene): void {
    const { ctx, stage, top, bottom, t, rate, chart } = scene;
    const { layout, colours } = this;
    const [middle, height] = [(top + bottom) / 2, bottom - top];
    const side = (picture: TexRef | null, sign: 1 | -1): void => {
      const width = sizeOf(picture)?.[0] ?? 0;
      // a hair over the stage, so there's no gap
      const x = sign * (stage.width / 2 - 0.05);
      upright(scene, middle, () => stretch(ctx, picture, sign < 0 ? x - width : x, height / -2, width, height));
    };
    side(this.sides.left, -1);
    side(this.sides.right, 1);

    eachColumn(scene, (i, width) => {
      const { back, left, right } = this.columns[i];
      if (back[3]) slab(ctx, width, top, bottom, css(back));
      ctx.fillStyle = css(colours.lines);
      if (left > 0) ctx.fillRect(width / -2, top, left * 0.74, -top);
      if (right > 0) ctx.fillRect(width / 2 - (i === stage.columns.length - 1 ? 0.16 : 0), top, right * 0.74, -top);
    });
    const hint = (sizeOf(this.hint)?.[1] ?? 0) * 0.9 * 1.6025;
    if (hint) stretch(ctx, this.hint, stage.width / -2, hint / -2, stage.width, hint);
    if (layout.line) slab(ctx, stage.width, 0, 1, css(colours.line, 0.9));

    eachColumn(scene, (i, width) => {
      const { down, released } = chart.key(i, t);
      const on = down ? 1 : 1 - share((t - released) / rate, LIGHT_GOES);
      const picture = frame(this.light, t / rate);
      const high = (sizeOf(picture)?.[1] ?? 0) * on;
      const tint = this.columns[i].light;
      if (high) layer(ctx, { alpha: on * tint[3] }, () => stretch(ctx, picture, width / -2, bottom - layout.light - high, width, high, tint));
    });
  }

  bar({ ctx, stage }: Scene): void {
    const half = this.layout.bar / 2;
    if (half > 0) slab(ctx, stage.width, -half, half, css(this.colours.bar));
  }

  target(scene: Scene): void {
    if (this.layout.keysUnder) this.keys(scene);
  }

  front(scene: Scene): void {
    const { ctx, bottom, t } = scene;
    if (!this.layout.keysUnder) this.keys(scene);
    const picture = frame(this.floor, t);
    const high = (sizeOf(picture)?.[1] ?? 0) * STABLE_SCALE;
    if (high) upright(scene, bottom - high / 2, () => sprite(ctx, picture, 0, 0, { scale: STABLE_SCALE }));
  }

  private keys(scene: Scene): void {
    const { ctx, chart, t, rate, bottom } = scene;
    eachColumn(scene, (i, width) => {
      const { down, released } = chart.key(i, t);
      const picture = this.columns[i][down || (t - released) / rate < KEY_STAYS ? "keyDown" : "key"];
      const high = sizeOf(picture)?.[1] ?? 0;
      if (high) stretch(ctx, picture, width / -2, bottom - high, width, high);
    });
  }

  // ── notes ────────────────────────────────────────────────────────────────

  /** Notes are as wide as the column, but all equally high. */
  private height(picture: TexRef | null): number {
    const [width, height] = sizeOf(picture) ?? [1, 0];
    return (height * this.noteWidth) / width;
  }

  private piece({ ctx }: Scene, width: number, picture: TexRef | null): void {
    const height = this.height(picture);
    if (height) stretch(ctx, picture, width / -2, -height, width, height);
  }

  note(scene: Scene, { column, width, seen }: NoteLook): void {
    this.piece(scene, width, frame(this.columns[column].note, seen));
  }

  hold(scene: Scene, { column, width, seen, since, from, to }: HoldLook): void {
    const { ctx } = scene;
    const parts = this.columns[column];
    const [head, tail] = [frame(parts.head, seen), frame(parts.tail, seen)];
    const [headHalf, tailHeight] = [this.height(head) / 2, this.height(tail)];
    within(ctx, width, Math.min(-headHalf, -to - tailHeight), -headHalf, () => {
      const end = -to - tailHeight / 2;
      this.body(scene, frame(parts.body, since), width, end, -from - headHalf - end);
      // the end is the start upside down
      layer(ctx, { y: -to - tailHeight, scale: -1, wide: -1 }, () => this.piece(scene, width, tail));
    });
    this.piece(scene, width, head);
  }

  private body({ ctx }: Scene, ref: TexRef | null, width: number, y: number, height: number): void {
    const picture = tex(ref);
    if (!picture || height <= 0) return;
    const { naturalWidth, naturalHeight } = picture.img;
    const part = this.stretched ? 1 : height / Math.max(height, BODY);
    ctx.drawImage(picture.img, 0, 0, naturalWidth, naturalHeight * part, width / -2, y, width, height);
  }

  // ── what a hit does ──────────────────────────────────────────────────────

  verdict(scene: Scene, { result, since }: Verdict): void {
    const { ctx, top } = scene;
    const picture = frame(this.verdicts[result], since);
    if (!picture) return;
    const { hit, verdict } = this.layout;
    // in the lower half it keeps its distance from the line, in the upper one from the top
    const line = STAGE_HEIGHT - hit;
    const y = verdict > line / 2 ? verdict - line : verdict + top;
    const going = since - 180;
    const alpha = going < 0 ? tween(since, 0, 1, 20, ease.out) : tween(going, 1, 0, 40, ease.in);
    const settled = since < 40 ? tween(since, 0.8, 1, 40) : tween(since - 40, 0.85, 0.7, 40);
    const scale = going < 0 ? settled : tween(going, 0.7, 0.4, 40, ease.in);
    upright(scene, y, () => layer(ctx, { alpha }, () => sprite(ctx, picture, 0, 0, { scale })));
  }

  burst(scene: Scene, { column, since }: Burst): void {
    const alpha = since < 80 ? since / 80 : 1 - share(since - 80, 120);
    this.lit(scene, frame(this.hitLight, since), this.columns[column].hitScale, alpha);
  }

  holdLight(scene: Scene, { column, since, over = 0, lasted }: HoldLight): void {
    this.lit(scene, frame(this.heldLight, since), this.columns[column].holdScale, share(lasted, 80) * (1 - share(over, 120)));
  }

  private lit(scene: Scene, picture: TexRef | null, scale: number, alpha: number): void {
    const { ctx } = scene;
    upright(scene, 0, () => layer(ctx, { alpha }, () => sprite(ctx, picture, 0, 0, { scale })));
  }
}
