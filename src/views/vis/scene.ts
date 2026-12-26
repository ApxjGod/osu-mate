/* scene.ts: what a style of the visualizer gets to draw a frame from, and a few things all of them need. */
import type { FeelFrame } from "../../lib/vis/feel";
import type { Beat } from "../../lib/vis/beat";
import type { Rgb } from "../../lib/vis/palette";
import type { Sound } from "../../lib/vis/sound";
import type { VisPrefs } from "../../lib/types";
import { isLinux } from "../../lib/api";
import { firstOut } from "../../ui/keep";
import type { Colour } from "../../ui/paint";
import { still } from "../../ui/still";
import type { Picture } from "./picture";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** A place for Stage's lights; with `flip` they hang down from its top. */
export interface Strip extends Box {
  flip: boolean;
}

export interface Look {
  a: Rgb;
  b: Rgb;
  /** nearly white, with a touch of `a` */
  ink: Rgb;
}

/** What to draw and what not, for the visualizer over a game in OBS. */
export interface Place {
  /** over something else: no picture, nothing that would cover it */
  over: boolean;
  /** Stage's lights, and where they go if not along the floor */
  lights: boolean;
  strip: Strip | null;
  /** everything may answer the play, not only the lights */
  whole: boolean;
}

export interface Scene {
  c: CanvasRenderingContext2D;
  /** the whole canvas */
  W: number;
  H: number;
  /** the part no bar is in front of */
  box: Box;
  /** how far below the box the floor is, as the lower bar has gone */
  drop: number;
  /** seconds since the last frame, and seconds played so far */
  dt: number;
  clock: number;
  /** seconds into the song, as long as it takes to hear them */
  time: number;
  playing: boolean;
  sound: Sound;
  beat: Beat | null;
  /** it begins with this frame */
  newBeat: boolean;
  /** 1 on the beat, less on the others of a bar, then fading */
  pulse: number;
  /** what things move by: beats and kicks, as much as the settings want */
  hit: number;
  /** 0 to 1 */
  kiai: number;
  look: Look;
  picture: Picture;
  track: Track;
  prefs: VisPrefs;
  /** someone plays in osu! and the visualizer follows it */
  play: FeelFrame | null;
  place: Place;
}

export interface Track {
  title: string;
  artist: string;
  version: string;
}

/** Draws frames; true if something still moves by itself. */
export type Draw = (scene: Scene) => boolean;

export const TAU = Math.PI * 2;
/** as the glows want colours: 0 to 1 */
export const light = (colour: Rgb): Colour => [colour[0] / 255, colour[1] / 255, colour[2] / 255, 1];
/** Gets closer to a goal in about `time` seconds. */
export const follow = (value: number, goal: number, dt: number, time: number): number => goal + (value - goal) * Math.exp(-dt / time);

const FACE = '"Instrument Sans", ui-sans-serif, system-ui, "Segoe UI", "Hiragino Sans", "Yu Gothic UI", sans-serif';
export const font = (size: number, weight = 600): string => `${weight} ${size}px ${FACE}`;

export interface Style {
  size: number;
  weight?: number;
  colour?: string | CanvasGradient;
  align?: "left" | "center" | "right";
  /** `y` is the middle of the letters instead of the line they stand on */
  middle?: boolean;
  /** the most room there is */
  room?: number;
}

/** Writes a line, cut off with "…" if there's no room. Tells how wide it got. */
export function write(c: CanvasRenderingContext2D, text: string, x: number, y: number, { size, weight, colour = "#fff", align = "left", middle = false, room = Infinity }: Style): number {
  Object.assign(c, { font: font(size, weight), fillStyle: colour, textAlign: align, textBaseline: middle ? "middle" : "alphabetic" });
  let width = c.measureText(text).width;
  if (width > room) {
    const letters = [...text];
    // about where it has to end, then letter by letter
    letters.length = Math.max(1, Math.floor((letters.length * room) / width) + 1);
    do letters.pop();
    while (letters.length > 1 && c.measureText(`${letters.join("").trimEnd()}…`).width > room);
    text = `${letters.join("").trimEnd()}…`;
    width = c.measureText(text).width;
  }
  c.fillText(text, x, y);
  return width;
}

const layers = new Map<string, HTMLCanvasElement>();

/** Something soft over the whole canvas that's painted once and kept. A quarter of the pixels do for it; but on
 * Linux making it larger is what's slow, so there it has all of them. */
export function layer(scene: Pick<Scene, "c" | "W" | "H">, name: string, paint: (c: CanvasRenderingContext2D, W: number, H: number) => void): HTMLCanvasElement | ImageBitmap {
  const { c, W, H } = scene;
  const share = isLinux ? 1 : 0.25;
  const [across, down] = [c.canvas.width, c.canvas.height].map((pixels) => Math.max(1, Math.ceil(pixels * share)));
  const made = firstOut(layers, `${name} ${across} ${down}`, 8, () => {
    const canvas = document.createElement("canvas");
    Object.assign(canvas, { width: across, height: down });
    const own = canvas.getContext("2d")!;
    own.scale(across / W, down / H);
    paint(own, W, H);
    return canvas;
  });
  return still(made);
}

/** A few shades of a colour are enough for a layer. */
export const coarse = (colour: Rgb): Rgb => colour.map((v) => Math.round(v / 10) * 10) as Rgb;

/** A gradient from one side to the other, as [place, colour] pairs. */
export function gradient(c: CanvasRenderingContext2D, [x0, y0, x1, y1]: [number, number, number, number], stops: [at: number, colour: string][]): CanvasGradient {
  const made = c.createLinearGradient(x0, y0, x1, y1);
  for (const [at, colour] of stops) made.addColorStop(Math.max(0, Math.min(1, at)), colour);
  return made;
}
