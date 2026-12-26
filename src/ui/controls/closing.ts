/* closing.ts: things go with an animation (.closing in the stylesheet), or at once for those who don't like that. */

export const reduceMotion = (): boolean => document.documentElement.classList.contains("reduce-motion");

/** Takes something off the screen, and says when it's gone. */
export function closeAnimated(el: HTMLElement, gone?: () => void, ms = 220): void {
  const remove = (): void => {
    el.remove();
    gone?.();
  };
  if (reduceMotion()) return remove();
  el.classList.add("closing");
  setTimeout(remove, ms);
}
