/* tour.ts — a short look around: the places in the sidebar, one after the other. Shown once after the
 * first import; again from Ctrl+K or Settings. */
import { keep } from "../lib/kept";
import { icon } from "../ui/icons";
import { reduceMotion } from "../ui/controls";
import { t } from "../lib/i18n";

let open: (() => void) | null = null;

export function startTour(): void {
  open?.();
  const steps: [string, string, string][] = [
    ["library", t("Your library"), t("Every map you have. Click a cover for its difficulties, press play to hear it, right-click for more.")],
    ["browse", t("Find new maps"), t("Search osu!'s maps and skins, listen first, and add them with one click.")],
    ["pp-farm", t("Maps worth pp"), t("“For me” shows the ones that fit how you play right now.")],
    ["training", t("Training"), t("A daily challenge, a session plan, courses, and the maps you put aside for later.")],
    ["insights", t("Insights"), t("What your plays say: when you play best, where you miss, what gives you pp.")],
    ["friends", t("Friends"), t("See what friends play, send challenges, and find scores you can beat.")],
  ];
  const at = (id: string) => document.querySelector<HTMLElement>(`.sidebar [data-nav="${id}"]`);
  // the places are in the menu
  const trigger = document.querySelector<HTMLElement>(".menu-trigger");
  const opened = trigger?.getAttribute("aria-expanded") === "false";
  if (opened) trigger!.click();
  const shown = steps.filter(([id]) => at(id));
  if (!shown.length) return;
  const el = document.createElement("div");
  el.className = "tour";
  el.innerHTML = `<div class="tour-hole"></div><div class="tour-card" role="dialog" aria-modal="true" aria-live="polite" tabindex="-1"></div>`;
  document.body.appendChild(el);
  const hole = el.querySelector<HTMLElement>(".tour-hole")!;
  const card = el.querySelector<HTMLElement>(".tour-card")!;
  const before = document.activeElement as HTMLElement | null;
  let i = 0;
  const place = () => {
    const target = at(shown[i][0]);
    if (!target) return end();
    target.scrollIntoView({ block: "nearest" });
    const r = target.getBoundingClientRect();
    Object.assign(hole.style, { transform: `translate(${r.left - 4}px, ${r.top - 4}px)`, width: `${r.width + 8}px`, height: `${r.height + 8}px` });
    const y = Math.max(12, Math.min(innerHeight - card.offsetHeight - 12, r.top + r.height / 2 - 40));
    const x = Math.min(innerWidth - card.offsetWidth - 12, r.right + 18);
    card.style.transform = `translate(${x}px, ${y}px)`;
  };
  const draw = () => {
    const [, title, text] = shown[i];
    card.innerHTML = `<b>${title}</b><p>${text}</p><div class="tour-foot"><span class="tour-dots">${shown.map((_, k) => `<i class="${k === i ? "on" : ""}"></i>`).join("")}</span><button class="btn btn-ghost btn-sm" type="button" data-t="end">${t("Skip")}</button><button class="btn btn-primary btn-sm" type="button" data-t="next">${i === shown.length - 1 ? `${icon("check")}${t("Done")}` : t("Next")}</button></div>`;
    place();
    card.querySelector<HTMLElement>('[data-t="next"]')!.focus({ preventScroll: true });
  };
  const step = (by: number) => {
    if (i + by >= shown.length) return end();
    i = Math.max(0, i + by);
    draw();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const all = [...card.querySelectorAll("button")];
      all[(all.indexOf(document.activeElement as HTMLButtonElement) + 1) % all.length].focus();
    } else if (e.key === "Escape") end();
    else if (e.key === "ArrowRight") step(1);
    else if (e.key === "ArrowLeft") step(-1);
    else if (e.key !== "Enter" && e.key !== " ") return;
    e.stopImmediatePropagation();
    if (e.key === "Escape") e.preventDefault();
  };
  const end = () => {
    open = null;
    settle.forEach(clearTimeout);
    if (opened && trigger!.getAttribute("aria-expanded") === "true") trigger!.click();
    keep("tour", 1);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("resize", place);
    el.classList.add("closing");
    setTimeout(() => el.remove(), reduceMotion() ? 0 : 220);
    before?.focus?.({ preventScroll: true });
  };
  open = end;
  // the menu's items roll in
  const settle = [250, 600, 1000].map((ms) => setTimeout(() => open === end && place(), ms));
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("resize", place);
  el.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLElement>("[data-t]")?.dataset.t;
    if (b === "end") end();
    else if (b === "next") step(1);
  });
  draw();
}
