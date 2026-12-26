/* skin.ts: what an osu!taiko skin has to draw. The playfield says what's there and when, and moves the
 * canvas: notes and all that happens at the target are drawn around 0, 0; the strip, its bar lines and the
 * drum down from its top. */
import type { Result } from "../../lib/replay";
import type { Canvas } from "../paint";
import type { TaikoChart } from "./chart";

export interface Scene {
  ctx: Canvas;
  /** song time, ms */
  t: number;
  /** how many of the song's ms pass in one */
  rate: number;
  chart: TaikoChart;
  /** how wide the strip is, how much of the canvas is above it, and how high that is in all */
  width: number;
  above: number;
  high: number;
}

/** All times here are in real ms since something happened; undefined: it hasn't. */
export interface NoteLook {
  /** how large it is across */
  size: number;
  rim: boolean;
  strong: boolean;
  kiai: boolean;
  /** for what's left to chance; a tick that flies away has none */
  id?: number;
  /** when it should be hit, song ms */
  time: number;
  hit?: number;
}

export interface RollLook {
  id: number;
  time: number;
  size: number;
  /** from its first to its last tick */
  length: number;
  strong: boolean;
  kiai: boolean;
  /** 0 to 1: how well it's hit */
  heat: number;
}

export interface TickLook {
  size: number;
  first: boolean;
  hit?: number;
}

export interface SwellLook {
  id: number;
  size: number;
  kiai: boolean;
  needed: number;
  /** how long ago each hit was */
  hits: readonly number[];
  /** less than 0 before it begins */
  begun: number;
  /** how long it lasts, song ms */
  lasts: number;
  over?: number;
  cleared: boolean;
}

/** A note that was hit or missed. */
export interface HitLook {
  result: Result;
  since: number;
  rim: boolean;
  kiai: boolean;
  /** since the second key of a strong one */
  both?: number;
  /** for what's left to chance */
  seed: number;
}

export interface TaikoSkin {
  /** everything behind the notes: the strip, the drum and whatever else a skin has there */
  stage(scene: Scene): void;
  /** below the bursts */
  glow?(scene: Scene): void;
  target(scene: Scene): void;
  bar(scene: Scene, major: boolean): void;
  note(scene: Scene, look: NoteLook): void;
  roll(scene: Scene, look: RollLook): void;
  tick(scene: Scene, look: TickLook): void;
  swell(scene: Scene, look: SwellLook): void;
  /** a hit's light, below the target and the notes */
  burst(scene: Scene, look: HitLook): void;
  /** and what's above them */
  verdict?(scene: Scene, look: HitLook): void;
}
