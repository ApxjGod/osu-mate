/* piece.ts: what the parts of the live overlay have in common. Each fills a place of its own and is told how the
 * play goes, every frame. */
import type { ObsBest, ObsMap, ObsTries } from "../../lib/obs-parts";
import type { TosuNow } from "../../lib/tosu";
import type { FeelEvent, FeelFrame } from "../../lib/vis/feel";
import { reduceMotion } from "../../ui/controls";

export interface Play {
  now: TosuNow;
  feel: FeelFrame;
  map: ObsMap | null;
  /** the tries before this one, and the best of them */
  tries: ObsTries | null;
  best: ObsBest | null;
  /** ms into the song */
  at: number;
  /** 0 to 1, if it's known */
  progress: number | null;
  end: End | null;
  /** seconds since the last frame */
  dt: number;
}
export interface End {
  kind: "fc" | "pass" | "fail";
  at: number;
  score: number;
  pp: number | null;
  /** nothing about it changes any more */
  final: boolean;
}

export interface Piece {
  /** a try begins */
  begin?(): void;
  draw?(play: Play): void;
  event?(event: FeelEvent, feel: FeelFrame): void;
}
export type MakePiece = (el: HTMLElement) => Piece;

/** A part's HTML, and everything in it that has a `data-is`, by that name. */
export function fill<Name extends string>(el: HTMLElement, html: string): Record<Name, HTMLElement> {
  el.innerHTML = html;
  return Object.fromEntries([...el.querySelectorAll<HTMLElement>("[data-is]")].map((one) => [one.dataset.is, one])) as Record<Name, HTMLElement>;
}

/** Closer to `to`, most of the way in `length` seconds. */
export const toward = (value: number, to: number, dt: number, length: number): number => to + (value - to) * Math.exp(-dt / length);

export function move(el: Element, frames: Keyframe[] | PropertyIndexedKeyframes, options: KeyframeAnimationOptions): Animation | null {
  return reduceMotion() ? null : el.animate(frames, options);
}
export const SPRING = "cubic-bezier(.34, 1.56, .64, 1)";
export const bump = (el: Element, by: number, duration = 450): void => void move(el, { scale: [1, by, 1], offset: [0, 0.35, 1] }, { duration, easing: SPRING });

export const percent = (share: number): string => `${(100 * Math.max(0, Math.min(1, share))).toFixed(3)}%`;
