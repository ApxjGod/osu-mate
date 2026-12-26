/* skin.ts: what an osu! skin has to draw. The playfield decides what is there and when, moves the canvas
 * to it (so everything is drawn around 0, 0 with circles of radius 64) and sets how visible it is. */
import type { Result } from "../../lib/replay";
import type { Canvas, Colour } from "../paint";

export interface Scene {
  ctx: Canvas;
  /** song time, ms */
  t: number;
}

/** All times here are in ms since something happened; undefined: it hasn't. */
export interface CircleLook {
  id: number;
  /** legacy skins also have a circle at a slider's end and wherever its ball turns */
  part: "circle" | "head" | "end";
  colour: Colour;
  /** its number in the combo, if it shows one */
  number?: number;
  /** what's white in the skin: a little darker until it can be hit, as is the colour */
  white: Colour;
  hit?: number;
}

export interface TickLook {
  colour: Colour;
  missed: boolean;
}

/** The arrow where a slider's ball turns; it points to the right. */
export interface ArrowLook {
  colour: Colour;
  white: Colour;
  /** it beats */
  beating: number;
  hit?: number;
  /** how long it takes to go once it's hit */
  leaves: number;
}

export interface BallLook {
  colour: Colour;
  /** which way it goes, in radians */
  direction: number;
  /** in osu!'s pixels for each ms */
  speed: number;
  /** since the slider began and ended; less than 0 before */
  begun: number;
  ended: number;
  /** since it was last followed, and since that ended */
  followed?: number;
  left?: number;
  /** since a tick was hit, and since one was missed while the circle around the ball was there */
  tick?: number;
  broken?: number;
}

export interface SpinnerLook {
  start: number;
  end: number;
  preempt: number;
  fadeIn: number;
  /** how far it's turned, in degrees */
  turn: number;
  /** 0 to 1 */
  done: number;
  cleared: boolean;
  /** when that is */
  clearedAt: number;
  turning: boolean;
  /** turns a minute */
  speed: number;
  /** the Hidden mod: no approach circle */
  hidden: boolean;
}

export interface ResultPiece {
  result: Result;
  since: number;
  /** for what's left to chance */
  seed: number;
}

export interface CursorLook {
  pressed?: number;
  released?: number;
}

export interface TrailPart {
  x: number;
  y: number;
  /** from 1 to 0, when it's gone */
  life: number;
}

export interface TrailKind {
  /** how long a part lasts, ms */
  lasts: number;
  /** a part every so many of osu!'s pixels; without it, 60 a second */
  every?: number;
}

/** A slider's line from its edge to its middle: the colour from each part of the way on. */
export interface BodyLook {
  radius: number;
  bands: readonly (readonly [from: number, colour: Colour])[];
}

export interface OsuSkin {
  readonly colours: readonly Colour[];
  readonly trailKind: TrailKind;
  body(colour: Colour): BodyLook;
  circle(scene: Scene, look: CircleLook): void;
  approach(scene: Scene, colour: Colour): void;
  tick(scene: Scene, look: TickLook): void;
  arrow(scene: Scene, look: ArrowLook): void;
  ball(scene: Scene, look: BallLook): void;
  spinner(scene: Scene, look: SpinnerLook): void;
  /** one of the dots from one object to the next, to the right; `since` it came */
  followPoint(scene: Scene, since: number): void;
  result(scene: Scene, piece: ResultPiece): void;
  trail(scene: Scene, parts: readonly TrailPart[]): void;
  cursor(scene: Scene, look: CursorLook): void;
}
