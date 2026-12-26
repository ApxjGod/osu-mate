/* segments.ts: a row of choices with a mark that glides to the one that's chosen. */

/** Gives a row its mark. What's returned puts it in place again, after a change nobody can see from outside. */
export function attachSegIndicator(row: HTMLElement, chosen = ".active"): () => void {
  const mark = document.createElement("span");
  mark.className = "seg-ind";
  mark.setAttribute("aria-hidden", "true");
  row.classList.add("seg-host");

  let wait = 0;
  const place = (): void => {
    // a page that writes its row anew takes the mark with it
    if (mark.parentNode !== row) row.append(mark);
    const choice = row.querySelector<HTMLElement>(chosen);
    const seen = !!choice?.offsetParent;
    mark.style.opacity = seen ? "1" : "0";
    if (!seen) return;
    const [from, to] = [row.getBoundingClientRect(), choice.getBoundingClientRect()];
    mark.style.setProperty("--seg-x", `${to.left - from.left + row.scrollLeft}px`);
    mark.style.setProperty("--seg-w", `${to.width}px`);
    // it glides only from the second time on
    if (!mark.classList.contains("ready")) requestAnimationFrame(() => mark.classList.add("ready"));
  };
  const soon = (): void => {
    cancelAnimationFrame(wait);
    wait = requestAnimationFrame(place);
  };

  row.append(mark);
  new MutationObserver((changes) => changes.some(({ target }) => target !== mark) && soon()).observe(row, {
    subtree: true, childList: true, attributes: true, attributeFilter: ["class"],
  });
  new ResizeObserver(place).observe(row);
  soon();
  return place;
}
