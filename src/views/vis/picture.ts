/* picture.ts: what's behind the visualizer. That's a song's cover, or its video or storyboard if it has one,
 * and the colours all of it has. */
import { isLinux } from "../../lib/api";
import { css, type Palette, paletteOf } from "../../lib/vis/palette";
import { readStoryboard } from "../../lib/vis/storyboard";
import type { VisPrefs } from "../../lib/types";
import { reduceMotion } from "../../ui/controls";
import { canvasFilters, soften } from "../../ui/soft-art";
import { glowBox } from "../../ui/glow";
import { still } from "../../ui/still";
import type { VisHost } from "./host";
import { type Box, coarse, gradient, layer, light, type Scene } from "./scene";
import { StoryboardView } from "./storyboard-view";

type Source = HTMLImageElement | HTMLVideoElement | HTMLCanvasElement | ImageBitmap;

/** pixels of the small copies colours are read from */
const SMALL = [48, 27] as const;
/** seconds until a new cover is all there, and between two looks at a video's colours */
const FADE = 0.7;
const LOOK = 0.125;
const EMPTY = ["#1f1c2b", "#0f0e14"] as const;

function sizeOf(source: Source): [number, number] {
  if (source instanceof HTMLVideoElement) return [source.videoWidth, source.videoHeight];
  return source instanceof HTMLImageElement ? [source.naturalWidth, source.naturalHeight] : [source.width, source.height];
}

interface Placing {
  /** 1: just large enough */
  zoom?: number;
  /** moved by this much of the width and the height */
  moved?: readonly [number, number];
}
/** All over a box; what doesn't fit is cut off. */
function fill(c: CanvasRenderingContext2D, source: Source, { x, y, w, h }: Box, { zoom = 1, moved = [0, 0] }: Placing = {}): void {
  const [width, height] = sizeOf(source);
  if (!width || !height) return;
  const scale = Math.max(w / width, h / height) * zoom;
  const [across, down] = [width * scale, height * scale];
  c.drawImage(source, x + (w - across) / 2 + moved[0] * w, y + (h - down) / 2 + moved[1] * h, across, down);
}

function board(width: number, height: number): CanvasRenderingContext2D {
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  return canvas.getContext("2d", { willReadFrequently: width <= 160 })!;
}

/** A small, blurred copy; `amount` as in the settings. `moving`: it's made again for every frame. */
function blurred(source: Source, amount: number, on?: CanvasRenderingContext2D): CanvasRenderingContext2D | null {
  const strength = Math.round(24 * amount);
  if (!strength) return null;
  // where a canvas can't blur, by hand for a cover; a video just gets very small
  const [w, h] = canvasFilters ? [320, 180] : on ? SMALL : [160, 90];
  const c = on ?? board(w, h);
  if (c.canvas.width !== w) Object.assign(c.canvas, { width: w, height: h });
  const box = { x: 0, y: 0, w, h };
  c.filter = "none";
  fill(c, source, box);
  if (canvasFilters) {
    // over the sharp one, or its edges would be see-through
    c.filter = `blur(${strength}px) saturate(1.35)`;
    fill(c, source, box);
  } else if (!on && !soften(c, w, h, strength / 2, { saturate: 1.35, brightness: 1 })) return null;
  return c;
}

function coloursOf(source: Source, on = board(...SMALL)): Palette | null {
  const [w, h] = SMALL;
  try {
    fill(on, source, { x: 0, y: 0, w, h });
    return paletteOf(on.getImageData(0, 0, w, h).data);
  } catch {
    // from somewhere else: it may be shown but not read
    return null;
  }
}

/** A song's cover. */
class Cover {
  private soft: { amount: number; copy: CanvasRenderingContext2D | null } | null = null;
  /** it with all that never changes over it, as large as the canvas */
  private plate: { name: string; canvas: HTMLCanvasElement } | null = null;

  constructor(
    readonly image: HTMLImageElement | null,
    readonly colours: Palette | null,
  ) {}

  static async load(url: string): Promise<Cover> {
    const image = Object.assign(new Image(), { crossOrigin: "anonymous", src: url });
    try {
      await image.decode();
      return new Cover(image, coloursOf(image));
    } catch {
      return new Cover(null, null);
    }
  }

  blurred(amount: number): HTMLCanvasElement | null {
    if (!this.image) return null;
    if (this.soft?.amount !== amount) this.soft = { amount, copy: blurred(this.image, amount) };
    return this.soft.copy?.canvas ?? null;
  }

  paint(c: CanvasRenderingContext2D, box: Box, soft: number, placing?: Placing): void {
    const { image } = this;
    if (image) return fill(c, settled(soft ? (this.blurred(soft) ?? image) : image), box, placing);
    c.fillStyle = gradient(c, [box.x, box.y, box.x + box.w, box.y + box.h], [[0, EMPTY[0]], [1, EMPTY[1]]]);
    c.fillRect(box.x, box.y, box.w, box.h);
  }

  /** The whole background in one picture, so a frame only has to copy it. */
  background({ c, W, H, prefs: { background, blur } }: Scene, dim: number): HTMLCanvasElement {
    const { width, height } = c.canvas;
    const soft = background === "blur" ? blur : 0;
    const name = [background, soft, dim, width, height].join();
    if (this.plate?.name === name) return this.plate.canvas;
    const canvas = Object.assign(document.createElement("canvas"), { width, height });
    const own = canvas.getContext("2d", { alpha: false })!;
    own.scale(width / W, height / H);
    own.fillStyle = "#060608";
    own.fillRect(0, 0, W, H);
    if (background !== "black") {
      this.paint(own, { x: 0, y: 0, w: W, h: H }, soft, { zoom: 1.03 });
      own.fillStyle = `rgb(0 0 0 / ${dim})`;
      own.fillRect(0, 0, W, H);
    }
    vignette(own, W, H);
    this.plate = { name, canvas };
    return canvas;
  }
}

const settled = (source: HTMLImageElement | HTMLCanvasElement): Source => (source instanceof HTMLCanvasElement ? still(source) : source);

function vignette(c: CanvasRenderingContext2D, W: number, H: number): void {
  const shade = c.createRadialGradient(W / 2, H * 0.45, H * 0.2, W / 2, H * 0.45, Math.max(W, H) * 0.75);
  shade.addColorStop(0, "rgb(0 0 0 / 0)");
  shade.addColorStop(1, "rgb(0 0 0 / .55)");
  c.fillStyle = shade;
  c.fillRect(0, 0, W, H);
}

/** Light coming up from below, as in kiai. */
export function glowBelow(scene: Scene, strength: number): void {
  if (strength < 0.005) return;
  const { c, W, H, look } = scene;
  const colour = coarse(look.a);
  const glow = layer(scene, `glow ${colour.join()}`, (own) => {
    const shine = own.createRadialGradient(W / 2, H * 1.05, 0, W / 2, H * 1.05, H);
    shine.addColorStop(0, css(colour));
    shine.addColorStop(1, css(colour, 0));
    own.fillStyle = shine;
    own.fillRect(0, 0, W, H);
  });
  c.save();
  c.globalAlpha = Math.min(1, strength);
  c.drawImage(glow, 0, 0, W, H);
  c.restore();
}

/** A beatmap's video, kept where the song is. */
class Film {
  private readonly video = document.createElement("video");
  private ready = false;
  private broken = false;
  private rest = 0;
  private readonly offset: number;

  constructor({ url, offset }: { url: string; offset: number }, changed: () => void) {
    this.offset = offset;
    Object.assign(this.video, { muted: true, playsInline: true, preload: "auto", crossOrigin: "anonymous", src: url });
    this.video.addEventListener("loadeddata", () => {
      this.ready = true;
      changed();
    });
    this.video.addEventListener("seeked", changed);
    // an old kind the browser doesn't know: the cover does as well
    this.video.addEventListener("error", () => (this.broken = true));
  }

  /** The video as it is at a moment of the song; null before and after it. */
  at(ms: number, playing: boolean, rate: number): HTMLVideoElement | null {
    const { video } = this;
    if (!this.ready || this.broken) return null;
    const goal = (ms - this.offset) / 1000;
    const there = goal >= 0 && !(goal > video.duration);
    // when nobody draws any more it has to stop by itself
    clearTimeout(this.rest);
    this.rest = window.setTimeout(() => video.pause(), 300);
    if (video.playbackRate !== rate) video.playbackRate = rate;
    if (!(playing && there)) video.pause();
    else if (video.paused) video.play().catch(() => {});
    if (!there) return null;
    // a small lag isn't worth the hitch of a jump
    if (!video.seeking && Math.abs(video.currentTime - goal) > (playing ? 0.25 : 0.05)) video.currentTime = goal;
    return video;
  }

  close(): void {
    clearTimeout(this.rest);
    this.video.pause();
    this.video.removeAttribute("src");
    this.video.load();
  }
}

export class Picture {
  private cover = new Cover(null, null);
  private last: Cover | null = null;
  /** how much of the new cover is there */
  private share = 1;
  private url: string | null = null;
  private map: string | null = null;
  private film: Film | null = null;
  private story: StoryboardView | null = null;
  /** what's asked for, so it isn't twice */
  private asked = { video: false, storyboard: false };
  /** what plays instead of the cover on this frame */
  private playing: { video: HTMLVideoElement | null; story: HTMLCanvasElement | null } = { video: null, story: null };
  private colours: { at: number; seen: Palette | null; on: CanvasRenderingContext2D | null } = { at: -Infinity, seen: null, on: null };
  private softFilm: CanvasRenderingContext2D | null = null;

  constructor(
    private readonly host: VisHost,
    private readonly changed: () => void,
  ) {}

  /** Another song or difficulty. */
  show(bg: string | null, map: string | null, prefs: VisPrefs): void {
    const url = bg && this.host.artUrl(bg, 1280);
    if (url !== this.url) {
      this.url = url;
      void (url ? Cover.load(url) : Promise.resolve(new Cover(null, null))).then((cover) => {
        if (this.url !== url) return;
        this.last = this.cover.image && !reduceMotion() ? this.cover : null;
        this.cover = cover;
        this.share = this.last ? 0 : 1;
        this.changed();
      });
    }
    if (map !== this.map) {
      this.map = map;
      this.stop();
    }
    this.sync(prefs);
  }

  /** Gets the video and the storyboard, or puts them away, as the settings want it. */
  sync({ video, storyboard }: VisPrefs): void {
    if (this.asked.video && !video) this.stop("video");
    if (this.asked.storyboard && !storyboard) this.stop("storyboard");
    const { map, host } = this;
    if (!map) return;
    const still = (what: keyof typeof this.asked): boolean => this.map === map && this.asked[what];
    if (video && !this.asked.video) {
      this.asked.video = true;
      host.video(map).then((found) => {
        if (found && still("video") && !this.film) this.film = new Film(found, this.changed);
      }, () => {});
    }
    if (storyboard && !this.asked.storyboard && host.storyboard) {
      this.asked.storyboard = true;
      host.storyboard(map).then((found) => {
        if (!found || !still("storyboard") || this.story) return;
        const read = readStoryboard(found.osu, found.osb);
        if (!read.sprites.length) return;
        this.story = new StoryboardView(read, found.url, this.changed);
        this.changed();
      }).catch((error: unknown) => console.warn("[storyboard]", error));
    }
  }

  private stop(what?: keyof typeof this.asked): void {
    if (what !== "storyboard") {
      this.film?.close();
      this.film = null;
      this.asked.video = false;
    }
    if (what !== "video") {
      this.story?.close();
      this.story = null;
      this.asked.storyboard = false;
    }
  }

  /** Before a frame is drawn. */
  step(dt: number, { ms, playing, rate, canvas }: { ms: number; playing: boolean; rate: number; canvas: HTMLCanvasElement }): void {
    this.share = Math.min(1, this.share + dt / FADE);
    if (this.share === 1) this.last = null;
    const video = this.film?.at(ms, playing, rate) ?? null;
    const story = this.story?.draw(ms, canvas.width, canvas.height, this.cover.image, video) ?? null;
    this.playing = { video, story };
  }

  /** Is it one that moves by itself? */
  get moves(): boolean {
    return !!(this.playing.story ?? this.playing.video);
  }
  get fading(): boolean {
    return this.share < 1;
  }
  get hasBlur(): boolean {
    return !this.moves && !!this.cover.image && !isLinux;
  }

  /** Its two colours, for a video as it is right now; null if nobody knows. */
  palette(now: number): Palette | null {
    const moving = this.playing.story ?? this.playing.video;
    if (!moving) this.colours.seen = null;
    else if (now - this.colours.at >= LOOK) {
      this.colours.on ??= board(...SMALL);
      this.colours.at = now;
      this.colours.seen = coloursOf(moving, this.colours.on);
    }
    return this.colours.seen ?? this.cover.colours;
  }

  /** All over a box, `soft` with the blur from the settings. A storyboard is never blurred. */
  paint({ c, prefs }: Scene, box: Box, { soft = false, ...placing }: Placing & { soft?: boolean } = {}): void {
    const { video, story } = this.playing;
    if (story) return fill(c, story, box, placing);
    if (video) {
      if (soft && prefs.blur) this.softFilm = blurred(video, prefs.blur, this.softFilm ?? board(2, 2));
      return fill(c, soft && prefs.blur && this.softFilm ? this.softFilm.canvas : video, box, placing);
    }
    this.last?.paint(c, box, soft ? prefs.blur : 0, placing);
    c.save();
    c.globalAlpha *= this.share;
    this.cover.paint(c, box, soft ? prefs.blur : 0, placing);
    c.restore();
  }

  /** The background as the settings want it, a little closer on every beat, with the light of kiai. */
  background(scene: Scene, dim = scene.prefs.dim): void {
    const { c, W, H, prefs, place } = scene;
    if (place.over) return;
    const all = { x: 0, y: 0, w: W, h: H };
    if (this.moves && prefs.background !== "black") {
      this.paint(scene, all, { soft: prefs.background === "blur" });
      c.fillStyle = `rgb(0 0 0 / ${dim})`;
      c.fillRect(0, 0, W, H);
      c.drawImage(layer(scene, "vignette", vignette), 0, 0, W, H);
    } else {
      // on Linux a copy is quick only as long as it isn't made larger
      const zoom = isLinux ? 1 : 1.005 + 0.025 * scene.hit;
      const box = { x: (W - W * zoom) / 2, y: (H - H * zoom) / 2, w: W * zoom, h: H * zoom };
      const copy = (cover: Cover): void => c.drawImage(cover.background(scene, dim), box.x, box.y, box.w, box.h);
      if (this.last) copy(this.last);
      c.save();
      c.globalAlpha = this.share;
      copy(this.cover);
      c.restore();
    }
    glowBelow(scene, scene.kiai * 0.32);
  }

  /** The cover in a box with round corners and light around it. */
  card(scene: Scene, box: Box, round: number, shine = 0): void {
    const { c } = scene;
    if (shine > 0) glowBox(c, box.x, box.y, box.w, box.h, round, scene.box.h * (0.05 + 0.08 * scene.sound.bass), light(scene.look.a), shine);
    c.save();
    c.beginPath();
    c.roundRect(box.x, box.y, box.w, box.h, round);
    c.clip();
    this.paint(scene, box);
    c.restore();
    c.strokeStyle = "rgb(255 255 255 / .14)";
    c.lineWidth = Math.max(1, scene.box.h * 0.0015);
    c.beginPath();
    c.roundRect(box.x, box.y, box.w, box.h, round);
    c.stroke();
  }

  close(): void {
    this.stop();
  }
}
