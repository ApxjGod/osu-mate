/* tips.ts: the few words that show up next to a control the pointer rests on: its data-tip, or its title.
 * Once one was read, the next ones come at once. */

const WAIT = 350;
/** ms after one went until the next has to wait again */
const STILL_READING = 400;
/** px to the control and to the window's edge */
const GAP = 8;

const bubble = document.createElement("div");
bubble.className = "tip";
bubble.setAttribute("role", "tooltip");

let over: HTMLElement | null = null;
let timer = 0;
let lastRead = -STILL_READING;

function hide(): void {
  clearTimeout(timer);
  over = null;
  if (!bubble.classList.contains("on")) return;
  lastRead = performance.now();
  bubble.classList.remove("on");
}

function show(control: HTMLElement): void {
  if (!control.dataset.tip || !control.isConnected) return;
  bubble.textContent = control.dataset.tip;
  // measured where it has all the room
  bubble.style.translate = "0 0";
  if (!bubble.isConnected) document.body.append(bubble);
  const [width, height] = [bubble.offsetWidth, bubble.offsetHeight];
  const box = control.getBoundingClientRect();
  const x = Math.max(GAP, Math.min(innerWidth - width - GAP, box.left + (box.width - width) / 2));
  const under = box.top - height - GAP < 6;
  bubble.classList.toggle("below", under);
  bubble.style.translate = `${Math.round(x)}px ${Math.round(under ? box.bottom + GAP : box.top - height - GAP)}px`;
  void bubble.offsetWidth;
  bubble.classList.add("on");
}

export function watchTips(): void {
  document.addEventListener("pointerover", ({ target }) => {
    const control = target instanceof Element ? target.closest<HTMLElement>("[title], [data-tip]") : null;
    if (!control) return;
    // the system's own would show up as well
    if (control.title) control.dataset.tip = control.title;
    control.removeAttribute("title");
    if (control === over) return;
    hide();
    if (!control.dataset.tip) return;
    over = control;
    timer = window.setTimeout(show, performance.now() - lastRead < STILL_READING ? 40 : WAIT, control);
  });
  document.addEventListener("pointerout", ({ relatedTarget }) => {
    if (over && !over.contains(relatedTarget as Node | null)) hide();
  });
  for (const what of ["pointerdown", "keydown"]) document.addEventListener(what, hide, true);
  for (const what of ["scroll", "blur"]) window.addEventListener(what, hide, true);
}
