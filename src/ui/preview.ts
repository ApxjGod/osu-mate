/* preview.ts — a map's preview from osu! (or a mirror): one at a time, and never over the player. */
import { t } from "../lib/i18n";
import { player } from "../player";
import { events as storeEvents, store } from "../lib/store";
import { toast } from "./controls";

/** a set on osu! */
interface Previewed { id: number }
/** ms a source gets to start before the next one is asked */
export const PATIENCE = 6000;

let preview: { audio: HTMLAudioElement; set: number } | null = null;
export const previewEvents: Set<() => void> = new Set();
const previewChanged = () => previewEvents.forEach((f) => f());

/** The sources a set's preview can come from, in turn. */
export const previewSources = (s: Previewed): string[] => [
  `https://b.ppy.sh/preview/${s.id}.mp3`,
  `https://osu.direct/api/media/preview/set/${s.id}`,
];

/** How loud a preview is: the player's curve, but not next to nothing at a low volume, as there may
 * be no slider in sight to notice it by. */
export function previewVolume(): number {
  const v = Math.max(0, Math.min(1, store.prefs.volume));
  return Math.max(v * v, v / 2);
}

/** Says why there's no sound when the volume is all the way down. */
export function tellMuted(): void {
  if (store.prefs.volume <= 0) toast(t("osu!mate's volume is at 0. Turn it up in the player."), { timeout: 5000 });
}

export function stopPreview(): void {
  if (!preview) return;
  preview.audio.pause();
  preview.audio.removeAttribute("src");
  preview.audio.load();
  preview = null;
  previewChanged();
}

export function playPreview(s: Previewed): void {
  if (preview?.set === s.id) return stopPreview();
  stopPreview();
  if (player.playing) player.toggle();
  const audio = new Audio();
  audio.volume = previewVolume();
  tellMuted();
  const sources = previewSources(s);
  let at = 0;
  let late = 0;
  const next = () => {
    clearTimeout(late);
    if (preview?.audio !== audio) return;
    if (at >= sources.length) {
      stopPreview();
      toast(t("This set's preview couldn't be loaded"), { kind: "danger", timeout: 3000 });
      return;
    }
    audio.src = sources[at++];
    audio.play().catch(() => {});
    late = window.setTimeout(next, PATIENCE);
  };
  audio.addEventListener("playing", () => clearTimeout(late));
  audio.addEventListener("error", next);
  audio.addEventListener("ended", stopPreview);
  preview = { audio, set: s.id };
  next();
  previewChanged();
}

storeEvents.on("prefs", (p) => {
  if ("volume" in p && preview) preview.audio.volume = previewVolume();
});

// the player starting stops a preview
player.bus.on("state", (playing) => {
  if (playing) stopPreview();
});

export const previewing = (set: number): boolean => preview?.set === set;

/** Marks the cards (data-set) in `el` whose preview plays. */
export function syncPreviews(el: HTMLElement): void {
  for (const b of el.querySelectorAll<HTMLElement>(".br-play")) {
    const card = b.closest<HTMLElement>("[data-set]")!;
    const on = previewing(+card.dataset.set!);
    card.classList.toggle("playing", on);
    b.setAttribute("aria-label", on ? t("Stop the preview") : t("Play the preview"));
    b.dataset.tip = on ? t("Stop the preview") : t("Play the preview");
  }
}
