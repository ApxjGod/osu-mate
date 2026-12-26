/* slider.ts: a track to click or drag along, for anything from none to all. */
import { clamp } from "./tween";

export interface SliderUse {
  /** `value`: 0 to 1; `done`: it was let go */
  move(value: number, done: boolean): void;
  /** for the arrow keys and the wheel */
  now?(): number;
  ready?(): boolean;
}

/** what an arrow key or a notch of the wheel is worth */
const STEP = 0.05;
const KEYS: Record<string, number> = { ArrowRight: STEP, ArrowUp: STEP, ArrowLeft: -STEP, ArrowDown: -STEP };

/** How far along an element the pointer is, 0 to 1. */
export function along(el: Element, { clientX }: MouseEvent): number {
  const { left, width } = el.getBoundingClientRect();
  return clamp((clientX - left) / width);
}

export function useSlider(track: HTMLElement, { move, now, ready }: SliderUse, wheelOn: HTMLElement[] = [track]): void {
  track.addEventListener("pointerdown", (event) => {
    if (event.button || ready?.() === false) return;
    const drag = new AbortController();
    track.setPointerCapture(event.pointerId);
    track.classList.add("dragging");
    move(along(track, event), false);
    track.addEventListener("pointermove", (at) => move(along(track, at), false), drag);
    for (const over of ["pointerup", "pointercancel"] as const) {
      track.addEventListener(
        over,
        (at) => {
          drag.abort();
          track.classList.remove("dragging");
          move(along(track, at), true);
        },
        drag,
      );
    }
  });
  if (!now) return;
  const change = (by: number, event: Event): void => {
    event.preventDefault();
    event.stopPropagation();
    move(clamp(now() + by), true);
  };
  track.addEventListener("keydown", (event) => event.key in KEYS && change(KEYS[event.key], event));
  for (const el of wheelOn) el.addEventListener("wheel", (event) => change(event.deltaY < 0 ? STEP : -STEP, event), { passive: false });
}

/** Shows how far along it is. */
export function showSlider(track: HTMLElement, value: number): void {
  track.style.setProperty("--v", `${value * 100}%`);
  track.setAttribute("aria-valuenow", String(Math.round(value * 100)));
}

export const sliderHtml = (label: string, extra = ""): string =>
  `<div class="pb-vol ${extra}" role="slider" aria-label="${label}" aria-valuemin="0" aria-valuemax="100" tabindex="0"><div class="pb-vol-fill"></div></div>`;
