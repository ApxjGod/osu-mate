/* skin.ts: what an osu!catch skin has to draw. The playfield says what's where and moves the canvas to it:
 * objects are drawn around 0, 0 with a radius of 64, the catcher from the middle of its top. */
import type { Canvas, Colour } from "../paint";
import type { Kind, Mood } from "./chart";

export interface Scene {
  ctx: Canvas;
  /** song time, ms */
  t: number;
}

export interface PieceLook {
  id: number;
  kind: Kind;
  colour: Colour;
  /** which of the four fruits it is */
  shape: number;
  hyper: boolean;
  /** how much of its border is there, 0 to 1 */
  border: number;
  /** since it came, and how long it falls, ms */
  since: number;
  falls: number;
  /** how it's drawn already: radians, and times its usual size */
  turn: number;
  size: number;
}

export interface CatcherLook {
  mood: Mood;
  colour: Colour;
  /** the time its pictures go by, ms */
  time: number;
}

/** Something was caught; drawn on the catcher. */
export interface BurstLook {
  /** where, from its middle */
  x: number;
  /** how far that can be */
  reach: number;
  since: number;
  colour: Colour;
  droplet: boolean;
  combo: number;
  /** for what's left to chance */
  seed: number;
  scale: number;
}

export interface CatchSkin {
  readonly colours: readonly Colour[];
  /** the catcher's while it hyperdashes, and that of the picture it leaves behind as it starts to */
  readonly hyper: Colour;
  readonly hyperStart: Colour;
  piece(scene: Scene, look: PieceLook): void;
  catcher(scene: Scene, look: CatcherLook): void;
  burst(scene: Scene, look: BurstLook): void;
}
