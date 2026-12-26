/* still.ts: pictures that are drawn once and then stay as they are.
 *
 * On Linux, drawing one canvas onto another sends all of it to the graphics card every time, as it could
 * have changed. An ImageBitmap can't change and stays there, which matters with hundreds of glows and
 * tinted pieces a frame. Elsewhere a canvas is just as good. */
import { isLinux } from "../lib/api";

let wanted = true;
/** what became of each canvas; null while that's being made, or if it can't be */
const made = new WeakMap<HTMLCanvasElement, ImageBitmap | null>();

export const stillsOn = (): boolean => isLinux && wanted;
/** Off for the frame meter's test of what they do. */
export function setStills(on: boolean): void {
  wanted = on;
}

/** What to draw for a finished canvas: its bitmap as soon as there is one. */
export function still(canvas: HTMLCanvasElement): HTMLCanvasElement | ImageBitmap {
  if (!stillsOn()) return canvas;
  if (!made.has(canvas) && canvas.width && canvas.height) {
    made.set(canvas, null);
    void createImageBitmap(canvas).then((bitmap) => made.set(canvas, bitmap), () => {});
  }
  return made.get(canvas) ?? canvas;
}

/** The canvas was drawn on again: what was made of it is of no use now. */
export const changed = (canvas: HTMLCanvasElement): boolean => made.delete(canvas);
