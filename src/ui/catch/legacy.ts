/* legacy.ts: osu!stable's skins on the osu!catch playfield, drawn the way osu!lazer does it (MIT, ppy Pty
 * Ltd). What a skin doesn't have comes from lazer's classic one, or from its triangles. */
import type { LoadedSkin } from "../../lib/skin/skins";
import { type Anim, frameAt, preload, tex, TextureChain, type TexRef } from "../../lib/skin/textures";
import { DEFAULT_COLOURS } from "../osu/defaults";
import { type Colour, fromBytes, layer, RED, sizeOf, sprite, withAlpha } from "../paint";
import { clamp, ease, tween } from "../tween";
import type { Mood } from "./chart";
import type { BurstLook, CatcherLook, CatchSkin, PieceLook, Scene } from "./skin";
import { type CatcherPictures, drawBurst, drawCatcher, drawPiece } from "./triangles";

const LARGEST: [number, number] = [160, 160];
const CATCHER = 0.35;
const FRUITS = ["fruit-pear", "fruit-grapes", "fruit-apple", "fruit-orange"];
/** skins from before this version can have the catcher under its old name */
const OLD = 2.3;

/** osu!stable draws a colour that's all see-through as if it wasn't */
const seen = (bytes: readonly number[]): Colour => {
  const colour = fromBytes(bytes);
  return colour[3] ? colour : withAlpha(colour, 1);
};

interface Picture {
  inside: TexRef | null;
  over: TexRef | null;
}

export class LegacySkin implements CatchSkin {
  readonly colours: readonly Colour[];
  readonly hyper: Colour;
  readonly hyperStart: Colour;
  private readonly hyperFruit: Colour;
  private readonly fruits: readonly Picture[];
  private readonly droplet: Picture;
  private readonly banana: Picture;
  private readonly catchers: Record<Mood, Anim | null>;
  /** what goes up when something is caught: a tall one and a wide one */
  private readonly tall: TexRef | null;
  private readonly wide: TexRef | null;

  private constructor({ chain: sources, own }: LoadedSkin, private readonly defaults: CatcherPictures) {
    const chain = new TextureChain(sources);
    const picture = (name: string): Picture => ({ inside: chain.texture(name), over: chain.texture(`${name}-overlay`) });
    this.fruits = FRUITS.map(picture);
    this.droplet = picture("fruit-drop");
    this.banana = picture("fruit-bananas");

    const ini = own?.ini;
    const colour = (name: string): Colour | null => {
      const bytes = ini?.colours.get(name);
      return bytes ? seen(bytes) : null;
    };
    this.colours = ini?.combo.length ? ini.combo.map(seen) : DEFAULT_COLOURS;
    this.hyper = colour("HyperDash") ?? RED;
    this.hyperStart = colour("HyperDashAfterImage") ?? this.hyper;
    this.hyperFruit = colour("HyperDashFruit") ?? this.hyper;

    const animation = (name: string): Anim | null => chain.animation(name, true, true, { applyConfigFrameRate: true });
    const isOld = !!own && own.version < OLD && !!(own.texture("fruit-ryuuta") ?? own.texture("fruit-ryuuta-0"));
    const idle = animation(isOld ? "fruit-ryuuta" : "fruit-catcher-idle");
    this.catchers = isOld ? { idle, fail: idle, kiai: idle } : { idle, fail: animation("fruit-catcher-fail") ?? idle, kiai: animation("fruit-catcher-kiai") ?? idle };

    // skins can't change these
    const classic = sources[sources.length - 1];
    this.tall = classic?.texture("scoreboard-explosion-2") ?? null;
    this.wide = classic?.texture("scoreboard-explosion-1") ?? null;
  }

  static async load(skin: LoadedSkin, defaults: CatcherPictures): Promise<LegacySkin> {
    const made = new LegacySkin(skin, defaults);
    const pictures = [...made.fruits, made.droplet, made.banana].flatMap(({ inside, over }) => [inside, over]);
    await preload([...pictures, made.tall, made.wide, ...Object.values(made.catchers)]);
    return made;
  }

  piece(scene: Scene, look: PieceLook): void {
    const { ctx } = scene;
    const { kind, shape, hyper, colour } = look;
    const small = kind === "droplet" || kind === "tiny";
    const { inside, over } = small ? this.droplet : kind === "banana" ? this.banana : this.fruits[shape];
    if (!tex(inside)) {
      drawPiece(scene, look);
      return;
    }
    layer(ctx, { scale: small ? 0.8 : 1 }, () => {
      if (hyper) layer(ctx, { alpha: 0.7, add: true }, () => sprite(ctx, inside, 0, 0, { max: LARGEST, scale: 1.2, tint: this.hyperFruit }));
      sprite(ctx, inside, 0, 0, { max: LARGEST, tint: colour });
      sprite(ctx, over, 0, 0, { max: LARGEST });
    });
  }

  catcher(scene: Scene, look: CatcherLook): void {
    const animation = this.catchers[look.mood];
    const picture = animation && frameAt(animation, look.time);
    const size = sizeOf(picture);
    // its line is 16 pixels below its top
    if (size) sprite(scene.ctx, picture, 0, (size[1] / 2 - 16) * CATCHER, { scale: CATCHER, tint: look.colour });
    else drawCatcher(scene, this.defaults, look);
  }

  burst(scene: Scene, look: BurstLook): void {
    if (!this.wide) {
      drawBurst(scene, look);
      return;
    }
    const { ctx } = scene;
    const { since, reach, combo, droplet, colour } = look;
    const x = clamp(look.x, 0.3 - reach, reach - 0.3);
    /** a picture that lies on its side, so it's turned to go up */
    const up = (picture: TexRef | null, height: number, width: number, alpha: number): void => {
      const size = sizeOf(picture);
      if (size) layer(ctx, { x, turn: -Math.PI / 2, scale: width, wide: height / width, alpha }, () => sprite(ctx, picture, size[0] / 2, 0, { tint: colour }));
    };
    layer(ctx, { scale: 0.5 }, () => {
      if (!droplet) up(this.tall, tween(since, 1, 16 * clamp(combo / 200, 0.35, 1.125), 160, ease.out), tween(since, 0.9, 1.1, 160, ease.out), 1 - since / 300);
      up(this.wide, 0.9, tween(since, 1, 1.3, 500, ease.out), 1 - since / 700);
    });
  }
}
