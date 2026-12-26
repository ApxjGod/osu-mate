/* pointer.ts: a soft light follows the pointer over things with .reveal (--rx and --ry). */

export function watchPointer(): void {
  const moved = ({ target, clientX, clientY }: PointerEvent): void => {
    const lit = target instanceof Element ? target.closest<HTMLElement>(".reveal") : null;
    if (!lit) return;
    const { left, top } = lit.getBoundingClientRect();
    lit.style.setProperty("--rx", `${clientX - left}px`);
    lit.style.setProperty("--ry", `${clientY - top}px`);
  };
  document.addEventListener("pointermove", moved, { passive: true });
}
