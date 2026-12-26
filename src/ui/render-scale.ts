/* render-scale.ts: how finely the playfields and visualizers are drawn. Fewer pixels take less time and
 * look softer. It's never lowered on its own: on Linux a canvas that doesn't match the screen's pixels is
 * scaled by the processor, which costs more than it saves. */

const COARSEST = 0.25;
let wanted = 1;

/** Canvas pixels for each CSS pixel; `max`: of the screen's own that are worth drawing. */
export const pixelRatio = (max = Infinity): number => wanted * Math.min(max, window.devicePixelRatio || 1);

export function setRenderScale(scale: number): void {
  wanted = Math.min(1, Math.max(COARSEST, scale));
}
