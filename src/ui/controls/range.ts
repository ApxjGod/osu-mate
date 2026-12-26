/* range.ts: a slider is filled up to its thumb (--pct in the stylesheet). */

export function updateRange(slider: HTMLInputElement): void {
  const [low, high] = [Number(slider.min || 0), Number(slider.max || 100)];
  const part = high > low ? (Number(slider.value) - low) / (high - low) : 0;
  slider.style.setProperty("--pct", `${(Math.min(1, Math.max(0, part)) * 100).toFixed(2)}%`);
}

/** Does that for all of them while they're moved. */
export function watchRanges(): void {
  const moved = ({ target }: Event): void => {
    if (target instanceof HTMLInputElement && target.type === "range") updateRange(target);
  };
  document.addEventListener("input", moved, { capture: true });
}
