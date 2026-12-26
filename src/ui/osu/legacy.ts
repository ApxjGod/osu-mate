/* legacy.ts: osu!stable's skins on the osu! playfield, drawn the way osu!lazer does it (MIT, ppy Pty Ltd).
 * What a skin doesn't have comes from lazer's classic one. */
import { GREAT, MEH, MISS, OK, type Result } from "../../lib/replay";
import { STABLE_SCALE } from "../../lib/skin/ini";
import type { LoadedSkin } from "../../lib/skin/skins";
import { type Anim, frameAt, preload, tex, TextureChain, type TexRef } from "../../lib/skin/textures";
import { chance, ease, share, tween } from "../tween";
import { BLACK, blend, type Canvas, type Colour, darken, fromBytes, layer, RED, sizeOf, sprite, WHITE, withAlpha } from "../paint";
import { type OsuChart, RADIUS } from "./chart";
import { DEFAULT_COLOURS, drawTrail, inBeat, type Pictures, SIZE, TRAIL } from "./defaults";
import type { ArrowLook, BallLook, BodyLook, CircleLook, CursorLook, OsuSkin, ResultPiece, Scene, SpinnerLook, TickLook, TrailKind, TrailPart } from "./skin";

const LARGEST: [number, number] = [SIZE * 2, SIZE * 2];
const LARGEST_BALL: [number, number] = [SIZE * 3, SIZE * 3];
const LARGEST_FOLLOW: [number, number] = [SIZE * 6, SIZE * 6];
/** numbers are drawn this much smaller */
const NUMBER = 0.8;

/** a slider from its edge in: a shadow, its border, its track */
const SHADOW = 5 / RADIUS;
const BORDER = 0.1875;
const TRACK_ALPHA = 0.7;

/** spinners are laid out on osu!stable's screen: this much larger than here, its middle column at 0 */
const SPINNER = 0.625;
const SPINNER_TOP = 29;
const SPINNER_MIDDLE = SPINNER_TOP + 219;
const SPINNER_AT = -248;
const METRE = 692 * SPINNER;
const FRAME = 1000 / 60;

const PICTURES = [
  "approachcircle",
  "sliderscorepoint",
  "reversearrow",
  "sliderb-nd",
  "sliderb-spec",
  "cursor",
  "cursormiddle",
  "cursortrail",
  "spinner-glow",
  "spinner-bottom",
  "spinner-top",
  "spinner-middle",
  "spinner-middle2",
  "spinner-background",
  "spinner-circle",
  "spinner-metre",
  "spinner-approachcircle",
  "spinner-spin",
  "spinner-clear",
] as const;
type Name = (typeof PICTURES)[number];

/** what each kind of circle is called, if the skin has its own */
const CIRCLES = { circle: "hitcircle", head: "sliderstartcircle", end: "sliderendcircle" } as const;
const RESULTS: Partial<Record<Result, string>> = { [GREAT]: "hit300", [OK]: "hit100", [MEH]: "hit50", [MISS]: "hit0" };

/** osu!stable draws a colour that's all see-through as if it wasn't */
const seen = (colour: Colour): Colour => (colour[3] ? colour : withAlpha(colour, 1));
const bytes = (colour: readonly number[] | null | undefined): Colour | null => (colour ? fromBytes(colour) : null);

export class LegacySkin implements OsuSkin {
  readonly colours: readonly Colour[];
  readonly trailKind: TrailKind;
  private readonly version: number;
  private readonly pictures: Record<Name, TexRef | null>;
  private readonly circles: Record<keyof typeof CIRCLES, { inside: TexRef | null; over: TexRef | null }>;
  private readonly digits: (TexRef | null)[];
  private readonly overlap: number;
  private readonly balls: TexRef[] = [];
  private readonly followCircle: Anim | null;
  private readonly followPoints: Anim | null;
  private readonly results = new Map<Result, Anim | null>();

  private readonly border: Colour;
  private readonly track: Colour | null;
  private readonly ballColour: Colour | null;
  private readonly spinnerColour: Colour;

  private readonly numberOnTop: boolean;
  /** lazer's own arrow is black on light colours */
  private readonly plainArrow: boolean;
  private readonly spinnerApproach: boolean;
  private readonly cursorIs: { centred: boolean; turning: boolean; growing: boolean };

  constructor({ chain: sources, own, entry }: LoadedSkin, chart: OsuChart, private readonly defaults: Pictures) {
    const chain = new TextureChain(sources);
    const ini = own?.ini;
    const setting = (name: string): string | undefined => ini?.config.get(name);
    const flag = (name: string, usually: boolean): boolean => {
      const value = setting(name)?.trim().toLowerCase();
      return value === undefined ? usually : value === "1" || value === "true";
    };
    const from = (name: string): (typeof sources)[number] | undefined => sources.find((source) => source.texture(name));

    this.version = own?.version ?? 2.7;
    this.pictures = Object.fromEntries(PICTURES.map((name) => [name, chain.texture(name)])) as Record<Name, TexRef | null>;

    const colours = ini?.colours;
    this.colours = ini?.combo.length ? ini.combo.map((colour) => seen(fromBytes(colour))) : DEFAULT_COLOURS;
    this.border = bytes(chart.sliderBorder ?? colours?.get("SliderBorder")) ?? WHITE;
    this.track = bytes(chart.sliderTrack ?? colours?.get("SliderTrackOverride"));
    // null: the slider's own
    this.ballColour = flag("AllowSliderBallTint", false) ? null : (bytes(colours?.get("SliderBall")) ?? WHITE);
    this.spinnerColour = bytes(colours?.get("SpinnerBackground")) ?? fromBytes([100, 100, 100]);

    // sliders only have circles of their own from the skin the usual circle is from
    const circleSource = from("hitcircle") ?? sources[0];
    const circle = (own: string): { inside: TexRef | null; over: TexRef | null } => {
      const name = circleSource?.texture(own) ? own : CIRCLES.circle;
      return { inside: chain.texture(name), over: chain.texture(`${name}overlay`) };
    };
    this.circles = { circle: circle(CIRCLES.circle), head: circle(CIRCLES.head), end: circle(CIRCLES.end) };
    const font = setting("HitCirclePrefix") ?? "default";
    this.digits = Array.from({ length: 10 }, (_, digit) => chain.texture(`${font}-${digit}`));
    this.overlap = Number.parseFloat(setting("HitCircleOverlap") ?? "-2") || 0;
    // the setting's name had a typo once, and skins still use it
    this.numberOnTop = !flag("HitCircleOverlayAboveNumber", flag("HitCircleOverlayAboveNumer", true));

    const arrowSource = from("reversearrow");
    this.plainArrow = !!arrowSource && (entry.kind === "classic" || arrowSource !== own);
    for (let frame = chain.texture("sliderb0"); frame; frame = chain.texture(`sliderb${this.balls.length}`)) this.balls.push(frame);
    const ball = chain.texture("sliderb");
    if (!this.balls.length && ball) this.balls.push(ball);
    this.followCircle = chain.animation("sliderfollowcircle", true, true, { applyConfigFrameRate: true });
    this.followPoints = chain.animation("followpoint", true, true, { applyConfigFrameRate: true });
    for (const [result, name] of Object.entries(RESULTS)) this.results.set(Number(result) as Result, chain.animation(name, true, false));

    this.spinnerApproach = !!this.pictures["spinner-background"] || (!!own && from("spinner-top") === own && entry.kind !== "classic");
    this.cursorIs = { centred: flag("CursorCentre", true), turning: flag("CursorRotate", true), growing: flag("CursorExpand", true) };
    const trail = sizeOf(this.pictures.cursortrail);
    // with a cursormiddle the trail is one line, without it single pictures
    const isLine = !!from("cursor")?.texture("cursormiddle");
    if (!this.pictures.cursortrail) this.trailKind = { lasts: 300, every: 2 };
    else this.trailKind = isLine ? { lasts: 500, every: Math.max(1, (trail?.[0] ?? TRAIL * STABLE_SCALE) / STABLE_SCALE / 2.5) } : { lasts: 150 };
  }

  /** Everything it draws with. */
  private all(): (TexRef | Anim | null)[] {
    const circles = Object.values(this.circles).flatMap(({ inside, over }) => [inside, over]);
    return [...Object.values(this.pictures), ...circles, ...this.digits, ...this.balls, this.followCircle, this.followPoints, ...this.results.values()];
  }

  static async load(skin: LoadedSkin, chart: OsuChart, defaults: Pictures): Promise<LegacySkin> {
    // its trail depends on how large a picture is
    await preload([new TextureChain(skin.chain).texture("cursortrail")]);
    const made = new LegacySkin(skin, chart, defaults);
    await preload(made.all());
    return made;
  }

  // ── circles ──────────────────────────────────────────────────────────────

  circle({ ctx }: Scene, { part, colour, number, white, hit }: CircleLook): void {
    const { inside, over } = this.circles[part];
    const since = hit ?? -1;
    const gone = { alpha: 1 - share(since, 240), scale: tween(since, 1, 1.4, 240, ease.out) };
    // only the first skins' numbers grow with the circle
    const numberGone = this.version > 1 ? { alpha: 1 - share(since, 60) } : gone;
    const drawNumber = (): void => {
      if (number) layer(ctx, numberGone, () => layer(ctx, { scale: NUMBER }, () => this.number(ctx, number, white)));
    };
    layer(ctx, gone, () => sprite(ctx, inside, 0, 0, { tint: seen(colour), max: LARGEST }));
    if (this.numberOnTop) {
      layer(ctx, gone, () => sprite(ctx, over, 0, 0, { tint: white, max: LARGEST }));
      drawNumber();
    } else {
      drawNumber();
      layer(ctx, gone, () => sprite(ctx, over, 0, 0, { tint: white, max: LARGEST }));
    }
  }

  private number(ctx: Canvas, number: number, white: Colour): void {
    const most = LARGEST[0] / NUMBER;
    const digits = [...String(number)].map((digit) => this.digits[Number(digit)]);
    const widths = digits.map((digit) => Math.min(sizeOf(digit)?.[0] ?? NaN, most));
    const width = widths.reduce((sum, one) => sum + one, 0) - this.overlap * (digits.length - 1);
    // a digit is missing
    if (Number.isNaN(width)) return;
    let x = width / -2;
    for (const [i, digit] of digits.entries()) {
      sprite(ctx, digit, x + widths[i] / 2, 0, { tint: white, max: [most, most] });
      x += widths[i] - this.overlap;
    }
  }

  approach({ ctx }: Scene, colour: Colour): void {
    sprite(ctx, this.pictures.approachcircle, 0, 0, { tint: seen(colour), max: LARGEST });
  }

  followPoint({ ctx }: Scene, since: number): void {
    if (this.followPoints) sprite(ctx, frameAt(this.followPoints, since), 0, 0, { max: [SIZE, RADIUS] });
  }

  result({ ctx }: Scene, { result, since, seed }: ResultPiece): void {
    const picture = this.results.get(result);
    if (!picture) return;
    layer(ctx, { alpha: share(since, 120) * (1 - share(since - 500, 600)) }, () => {
      const draw = (): boolean => sprite(ctx, frameAt(picture, since));
      if (picture.frames.length > 1) draw();
      else if (result !== MISS) layer(ctx, { scale: since < 96 ? tween(since, 0.6, 1.1, 96) : tween(since - 96, 0.9, 1, 24) }, draw);
      else {
        const tilt = (chance(seed)() * 2 - 1) * 8.6;
        const turn = since < 120 ? tween(since, 0, tilt, 120) : tween(since - 120, tilt, tilt * 2, 980, ease.in);
        const y = this.version > 1 ? -5 + tween(since, 0, 80, 1100, ease.in) : 0;
        layer(ctx, { y, turn: (turn * Math.PI) / 180, scale: tween(since, 1.6, 1, 100, ease.in) }, draw);
      }
    });
  }

  // ── sliders ──────────────────────────────────────────────────────────────

  body(colour: Colour): BodyLook {
    const track = withAlpha(this.track ?? colour, TRACK_ALPHA);
    const [outside, inside] = [darken(track, 0.1), lighter(track)];
    const shadow = [0, 1, 2].map((i) => [(SHADOW * i) / 3, withAlpha(BLACK, (0.25 * (i + 0.5)) / 3)] as const);
    const steps = Array.from({ length: 10 }, (_, i) => [BORDER + ((1 - BORDER) * i) / 10, blend(outside, inside, (i + 0.5) / 10)] as const);
    return { radius: RADIUS, bands: [...shadow, [SHADOW, this.border], ...steps] };
  }

  tick({ ctx }: Scene, { missed }: TickLook): void {
    sprite(ctx, this.pictures.sliderscorepoint, 0, 0, { tint: missed ? RED : WHITE, max: [SIZE, SIZE] });
  }

  arrow({ ctx }: Scene, { colour, beating, hit, leaves }: ArrowLook): void {
    const at = inBeat(beating) / 300;
    const isOld = this.version <= 1;
    // the first skins' arrows also rock
    const rock = hit === undefined && isOld ? 5.625 - 11.25 * at : 0;
    const scale = hit !== undefined ? tween(hit, 1, 1.4, leaves, ease.out) : 1.3 - 0.3 * (isOld ? at : ease.out(at));
    const isLight = colour[0] + colour[1] + colour[2] > 600 / 255;
    layer(ctx, { turn: (rock * Math.PI) / 180, scale }, () => sprite(ctx, this.pictures.reversearrow, 0, 0, { tint: this.plainArrow && isLight ? BLACK : WHITE, max: LARGEST }));
  }

  ball({ ctx }: Scene, look: BallLook): void {
    this.around(ctx, look);
    const { begun, ended, speed, direction, colour } = look;
    if (begun < 0 || ended >= 0 || !this.balls.length) return;
    sprite(ctx, this.pictures["sliderb-nd"], 0, 0, { tint: fromBytes([5, 5, 5]), max: LARGEST_BALL });
    // it rolls as fast as it goes
    const frame = Math.max(FRAME, speed > 0 ? (0.15 / speed) * FRAME : 0);
    layer(ctx, { turn: direction }, () => sprite(ctx, this.balls[Math.floor(begun / frame) % this.balls.length], 0, 0, { tint: this.ballColour ?? colour, max: LARGEST_BALL }));
    layer(ctx, { add: true }, () => sprite(ctx, this.pictures["sliderb-spec"], 0, 0, { max: LARGEST_BALL }));
  }

  /** The circle around a ball that's followed. It stays when it's let go. */
  private around(ctx: Canvas, { followed, ended, tick, broken }: BallLook): void {
    if (!this.followCircle || followed === undefined) return;
    // how long there was to follow it
    const time = Math.max(1, followed - ended);
    let scale = tween(followed, 1, 2, Math.min(180, time), ease.out);
    let alpha = share(followed, Math.min(60, time));
    if (tick !== undefined && tick <= followed && ended < 0 && scale >= 2) scale = tween(tick, 2.2, 2, 200);
    if (broken !== undefined) {
      scale = tween(broken, scale, 4, 100);
      alpha *= 1 - share(broken, 100);
    }
    if (ended >= 0) {
      scale = tween(ended, scale, 1.6, 200, ease.out);
      alpha *= tween(ended, 1, 0, 200, ease.in);
    }
    const picture = frameAt(this.followCircle, followed);
    layer(ctx, { alpha }, () => sprite(ctx, picture, 0, 0, { scale: scale / 2, max: LARGEST_FOLLOW }));
  }

  // ── spinners ─────────────────────────────────────────────────────────────

  spinner(scene: Scene, look: SpinnerLook): void {
    const { ctx, t } = scene;
    const { start, end, fadeIn, hidden, clearedAt } = look;
    const isOld = !!this.pictures["spinner-background"];
    if (!isOld && !this.pictures["spinner-top"]) return;
    const words = (name: Name, y: number, alpha: number, scale = SPINNER): void => layer(ctx, { alpha }, () => sprite(ctx, this.pictures[name], 0, SPINNER_TOP + y, { scale }));
    const length = end - start;
    layer(ctx, { y: SPINNER_AT, alpha: share(t - start + fadeIn, fadeIn) }, () => {
      if (isOld) this.oldSpinner(scene, look);
      else this.newSpinner(scene, look);
      if (this.spinnerApproach && !hidden && t <= end) sprite(ctx, this.pictures["spinner-approachcircle"], 0, SPINNER_MIDDLE, { scale: SPINNER * 1.86 * tween(t - start, 1, 0.1, length) });
      if (t >= end) return;
      const goes = Math.min(400, length);
      words("spinner-spin", 335, share(t - start + fadeIn / 2, fadeIn / 2) * (1 - share(t - end + goes, goes)));
      if (t < clearedAt) return;
      // it comes down large and settles, which has to fit before the end
      const since = t - Math.min(clearedAt, end - 400);
      const scale = since < 240 ? tween(since, 2, 0.8, 240, ease.out) : tween(since - 240, 0.8, 1, 160);
      words("spinner-clear", 115, tween(since, 0, 1, 400, ease.out) * share(end - t, 50), SPINNER * scale);
    });
  }

  private newSpinner({ ctx, t }: Scene, { start, end, turn, done }: SpinnerLook): void {
    const pictures = this.pictures;
    const part = (name: Name, by: number, tint = WHITE): void => layer(ctx, { turn: (turn * by * Math.PI) / 180 }, () => sprite(ctx, pictures[name], 0, 0, { tint }));
    // the top one is slower if there's another below that turns with the cursor
    const top = pictures["spinner-middle2"] ? 0.5 : 1;
    layer(ctx, { y: SPINNER_MIDDLE, scale: SPINNER * (0.8 + 0.2 * ease.out(done)) }, () => {
      layer(ctx, { alpha: done * (1 - share(t - end, 300)), add: true }, () => sprite(ctx, pictures["spinner-glow"], 0, 0, { tint: fromBytes([3, 151, 255]) }));
      part("spinner-bottom", top / 3);
      part("spinner-top", top);
      part("spinner-middle2", 1);
      part("spinner-middle", 0, blend(WHITE, RED, t <= start ? 0 : share(t - start, Math.max(1, end - start))));
    });
  }

  private oldSpinner({ ctx, t }: Scene, { turn, done }: SpinnerLook): void {
    sprite(ctx, this.pictures["spinner-background"], 0, SPINNER_MIDDLE, { scale: SPINNER, tint: this.spinnerColour });
    layer(ctx, { y: SPINNER_MIDDLE, turn: (turn * Math.PI) / 180 }, () => sprite(ctx, this.pictures["spinner-circle"], 0, 0, { scale: SPINNER }));
    const metre = tex(this.pictures["spinner-metre"]);
    if (!metre) return;
    // ten bars from the bottom; the next one blinks once it's half full
    const tenths = Math.min(9.9, done * 10);
    const blinks = tenths % 1 > 0.5 && Math.floor(t / 50) % 2 === 1;
    const height = ((Math.floor(tenths) + Number(blinks)) / 10) * METRE;
    layer(ctx, {}, () => {
      ctx.beginPath();
      ctx.rect(-320, SPINNER_TOP + METRE - height, 640, height);
      ctx.clip();
      ctx.drawImage(metre.img, -320, SPINNER_TOP, metre.w * SPINNER, metre.h * SPINNER);
    });
  }

  // ── the cursor ───────────────────────────────────────────────────────────

  trail(scene: Scene, parts: readonly TrailPart[]): void {
    const { cursortrail } = this.pictures;
    const size = sizeOf(cursortrail);
    if (!size) return drawTrail(scene, parts, this.defaults.trail, TRAIL, 1.7);
    const isLine = this.trailKind.every !== undefined;
    // the newest part of a line would only make the cursor brighter
    drawTrail(scene, isLine ? parts.filter(({ life }) => life < 0.999) : parts, cursortrail, Math.max(...size) / STABLE_SCALE, 1, isLine);
  }

  cursor({ ctx, t }: Scene, { pressed, released }: CursorLook): void {
    const { cursor, cursormiddle } = this.pictures;
    if (!cursor) return;
    const { centred, turning, growing } = this.cursorIs;
    const look = { scale: 1 / STABLE_SCALE, origin: centred ? 0.5 : 0 };
    let scale = 1;
    if (growing && pressed !== undefined) scale = tween(pressed, 1, 1.3, 100, ease.out);
    else if (growing && released !== undefined) scale = tween(released, 1.3, 1, 100, ease.out);
    layer(ctx, { turn: turning ? ((t % 10_000) / 10_000) * Math.PI * 2 : 0, scale }, () => sprite(ctx, cursor, 0, 0, look));
    sprite(ctx, cursormiddle, 0, 0, look);
  }
}

/** The middle of a slider in osu!stable: a little brighter and a little whiter. */
function lighter([r, g, b, a]: Colour): Colour {
  const light = (v: number): number => Math.min(1, v * 1.125 + 0.25);
  return [light(r), light(g), light(b), a];
}
