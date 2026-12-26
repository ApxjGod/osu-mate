/* visualizer.ts: puts a frame together (the sound, the beat, the colours, the picture) and has a style draw it.
 * Colours glide from song to song, and one style fades into the next. */
import { type AnalyserSet, Sound } from "../../lib/vis/sound";
import { type Beat, beatAt, inKiai } from "../../lib/vis/beat";
import { css, hexRgb, mix, type Palette, type Rgb, WHITE } from "../../lib/vis/palette";
import type { FeelFrame } from "../../lib/vis/feel";
import { t } from "../../lib/i18n";
import type { VisPrefs, VisStyle } from "../../lib/types";
import { reduceMotion } from "../../ui/controls";
import { pixelRatio } from "../../ui/render-scale";
import type { VisHost } from "./host";
import { Picture } from "./picture";
import { type Draw, follow, type Track } from "./scene";
import { aurora } from "./styles/aurora";
import { hifi } from "./styles/hifi";
import { ring } from "./styles/ring";
import { spectrum } from "./styles/spectrum";
import { stage } from "./styles/stage";
import { stars } from "./styles/stars";
import { tunnel } from "./styles/tunnel";
import { wave } from "./styles/wave";

export const STYLES: { id: VisStyle; name: string; make: () => Draw }[] = [
  { id: "stage", name: t("Stage"), make: stage },
  { id: "spectrum", name: t("Spectrum"), make: spectrum },
  { id: "ring", name: t("Ring"), make: ring },
  { id: "wave", name: t("Wave"), make: wave },
  { id: "aurora", name: t("Aurora"), make: aurora },
  { id: "tunnel", name: t("Tunnel"), make: tunnel },
  { id: "stars", name: t("Starfield"), make: stars },
  { id: "hifi", name: "Hi-Fi", make: hifi },
];
const styleOf = (id: VisStyle) => STYLES.find((style) => style.id === id) ?? STYLES[0];

/** Two colours that go together. They're remembered by their place here, so new ones go to the end. */
export const PAIRS: { a: string; b: string; name: string }[] = [
  { a: "#ff6a88", b: "#ffc163", name: t("Sunset") },
  { a: "#45dcc8", b: "#4a86ff", name: t("Lagoon") },
  { a: "#c6f04f", b: "#35c98a", name: t("Meadow") },
  { a: "#ff5247", b: "#ffa63d", name: t("Ember") },
  { a: "#9a86ff", b: "#ff82cf", name: t("Orchid") },
  { a: "#f1f2ff", b: "#7f88a8", name: t("Moonlight") },
];

/** seconds a finale takes before the score may cover it */
const FINALE = { fc: 3.4, pass: 2.2, fail: 0 };
/** seconds for colours to glide and for a style to fade into another */
const GLIDE = 0.25;
const CROSS = 0.45;
const FLASH = { off: 0, soft: 0.16, full: 0.4 };

/** What the bars leave: their heights, and how far the lower one has gone down. */
export interface Room {
  top: number;
  bottom: number;
  drop: number;
}

export class Visualizer {
  private readonly sound = new Sound();
  private readonly picture: Picture;
  private prefs: VisPrefs;
  private style: { id: VisStyle; draw: Draw };
  private track: Track = { title: "", artist: "", version: "" };
  private timing: { map: string; beats: number[]; kiai: number[] } | null = null;
  private map: string | null = null;
  private clock = 0;
  private beat = Number.NaN;
  private kiai = 0;
  private flash = { left: 0, at: 0 };
  private colours: Palette | null = null;
  private accent: Palette & { at: number } = { a: WHITE, b: WHITE, at: -Infinity };
  /** the last picture of the style before */
  private leaving: { canvas: HTMLCanvasElement; left: number } | null = null;
  private drop = 0;
  private play: FeelFrame | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    /** something new is there: a frame would be good */
    private readonly wake: () => void,
    private readonly host: VisHost,
  ) {
    this.prefs = host.prefs();
    this.picture = new Picture(host, wake);
    this.style = { id: this.prefs.style, draw: styleOf(this.prefs.style).make() };
  }

  /** The settings may have changed. */
  sync(): void {
    this.prefs = this.host.prefs();
    this.picture.sync(this.prefs);
    const { style } = this.prefs;
    if (style !== this.style.id) {
      const { width, height } = this.canvas;
      if (width && height && !reduceMotion()) {
        const canvas = Object.assign(document.createElement("canvas"), { width, height });
        canvas.getContext("2d")!.drawImage(this.canvas, 0, 0);
        this.leaving = { canvas, left: 1 };
      }
      this.style = { id: style, draw: styleOf(style).make() };
    }
    this.wake();
  }

  setTrack({ bg, mapId, ...track }: { bg: string | null; mapId: string | null } & Track): void {
    this.track = track;
    this.picture.show(bg, mapId, this.prefs);
    this.sound.forget();
    this.beat = Number.NaN;
    if (mapId !== this.map) {
      this.map = mapId;
      this.timing = null;
      if (mapId) void this.learn(mapId);
    }
    this.wake();
  }

  private async learn(map: string): Promise<void> {
    try {
      const timing = await this.host.timing(map);
      if (this.map === map) this.timing = { map, ...timing };
      this.wake();
    } catch {
      // without its beats the drums have to do
    }
  }

  private wanted(now: number): Palette {
    const { colors, own, ownPair } = this.prefs;
    const seen = colors === "cover" ? this.picture.palette(now) : null;
    if (seen) return seen;
    if (colors === "own") {
      const { a, b } = (own < 0 && ownPair) || (PAIRS[own] ?? PAIRS[0]);
      return { a: hexRgb(a), b: hexRgb(b) };
    }
    if (now - this.accent.at > 0.5) {
      const css = getComputedStyle(document.documentElement);
      this.accent = { a: hexRgb(css.getPropertyValue("--accent")), b: hexRgb(css.getPropertyValue("--accent-ink")), at: now };
    }
    return this.accent;
  }

  /** Lets the colours come closer to what they should be. Tells if they aren't there yet. */
  private glide(now: number, dt: number): boolean {
    const goal = this.wanted(now);
    const share = this.colours ? 1 - Math.exp(-dt / GLIDE) : 1;
    const from = this.colours ?? goal;
    this.colours = { a: mix(from.a, goal.a, share), b: mix(from.b, goal.b, share) };
    const off = (one: Rgb, other: Rgb): number => one.reduce((most, v, i) => Math.max(most, Math.abs(v - other[i])), 0);
    return Math.max(off(this.colours.a, goal.a), off(this.colours.b, goal.b)) > 1;
  }

  /** The beat now, and how hard it pushes. */
  private feelBeat(ms: number, rate: number, playing: boolean): { beat: Beat | null; newBeat: boolean; pulse: number } {
    const beat = this.timing && beatAt(this.timing.beats, ms);
    const newBeat = !!beat && beat.key !== this.beat;
    this.beat = beat?.key ?? Number.NaN;
    if (!beat) return { beat, newBeat, pulse: this.sound.kick };
    const since = (beat.phase * beat.length) / rate / 1000;
    return { beat, newBeat, pulse: playing ? Math.exp(-since / 0.12) * (beat.inBar ? 0.65 : 1) : 0 };
  }

  /** A flash on the first beat of each bar in kiai, or on kicks, twice a second at most. */
  private strikes(beat: Beat | null, newBeat: boolean, kiai: boolean, now: number): boolean {
    if (beat) return newBeat && !beat.inBar && kiai;
    return this.sound.drum === "kick" && this.prefs.flashes === "full" && now - this.flash.at > 0.5;
  }

  /** Draws a frame. True if there's more to come although nothing may be playing. */
  frame(dt: number, room: Room): boolean {
    const { canvas, prefs, host, sound, picture } = this;
    const { clientWidth: W, clientHeight: H } = canvas;
    if (!W || !H) return false;
    const ratio = pixelRatio(2);
    const [width, height] = [Math.round(W * ratio), Math.round(H * ratio)];
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    const c = canvas.getContext("2d")!;
    const now = performance.now() / 1000;
    const calm = reduceMotion();
    const place = { over: false, lights: true, strip: null, whole: true, ...host.place?.() };

    const playing = host.playing();
    const rate = host.rate();
    const heard: AnalyserSet | null = playing ? host.analysers() : null;
    sound.hear(heard, dt, prefs);
    if (playing) this.clock += dt;
    const position = host.position();
    const ms = (position - host.latency() * rate) * 1000;
    const { beat, newBeat, pulse } = this.feelBeat(ms + prefs.offset, rate, playing);
    picture.step(dt, { ms, playing, rate, canvas });
    // a video has its own rhythm
    const push = picture.moves ? 0 : prefs.pulse * (calm ? 0.3 : 1);
    const hit = Math.min(1, Math.max(pulse, sound.kick * 0.8)) * push;

    const lively = prefs.kiai && playing && !!this.timing && inKiai(this.timing.kiai, ms + prefs.offset);
    this.kiai = follow(this.kiai, Number(lively), dt, lively ? 0.25 : 0.6);
    this.flash.left *= Math.exp(-dt / 0.1);
    if (!calm && !place.over && playing && FLASH[prefs.flashes] && this.strikes(beat, newBeat, lively, now)) this.flash = { left: beat ? 1 : 0.8, at: now };

    const gliding = this.glide(now, dt);
    const { a, b } = this.colours!;
    this.play = prefs.react || prefs.stats ? host.play(dt, now) : null;
    const sliding = room.drop !== this.drop;
    this.drop = room.drop;

    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    c.save();
    let moving = false;
    try {
      moving = this.style.draw({
        c,
        W,
        H,
        box: { x: 0, y: room.top, w: W, h: Math.max(1, H - room.top - room.bottom) },
        drop: room.drop,
        dt,
        clock: this.clock,
        time: position / rate,
        playing,
        sound,
        beat,
        newBeat,
        pulse,
        hit,
        kiai: this.kiai,
        look: { a, b, ink: mix(a, WHITE, 0.7) },
        picture,
        track: this.track,
        prefs,
        play: this.play,
        place,
      });
    } catch (error) {
      console.error("[visualizer]", this.style.id, error);
    }
    c.restore();
    const flash = this.flash.left * FLASH[prefs.flashes];
    if (flash > 0.005) {
      c.fillStyle = css(mix(a, WHITE, 0.5), flash);
      c.fillRect(0, 0, W, H);
    }
    if (this.leaving && (this.leaving.left -= dt / CROSS) <= 0) this.leaving = null;
    if (this.leaving) {
      c.globalAlpha = this.leaving.left;
      c.drawImage(this.leaving.canvas, 0, 0, W, H);
      c.globalAlpha = 1;
    }
    return moving || gliding || sliding || sound.moving || picture.fading || !!this.leaving || !!this.play || this.kiai > 0.01 || flash > 0.005 || (picture.moves && playing);
  }

  /** ms a finale of the stage still needs before a score should cover it. */
  finaleLeft(): number {
    const end = this.play?.end;
    if (!end || !this.prefs.react || this.style.id !== "stage") return 0;
    return Math.max(0, FINALE[end.kind] - end.t) * 1000;
  }
}
