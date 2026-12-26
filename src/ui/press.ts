/* press.ts: buttons that are on or off, or of which one is. */

export function press(root: ParentNode, selector: string, on: boolean): void {
  for (const button of root.querySelectorAll(selector)) {
    button.classList.toggle("active", on);
    button.setAttribute("aria-pressed", String(on));
  }
}

/** Presses those of the buttons with this data attribute that `on` says are. */
export function pressEach(root: ParentNode, data: string, on: (value: string) => boolean): void {
  for (const button of root.querySelectorAll(`[data-${data}]`)) {
    const is = on(button.getAttribute(`data-${data}`)!);
    button.classList.toggle("active", is);
    button.setAttribute(button.getAttribute("role") === "tab" ? "aria-selected" : "aria-pressed", String(is));
  }
}
