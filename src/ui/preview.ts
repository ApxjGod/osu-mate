/* preview.ts — a map's preview from the mirrors: one at a time, and never over the player. */
import { t } from "../lib/i18n";
import { player } from "../player";
import { store } from "../lib/store";
import { toast } from "./controls";

/** a set on osu!, and one of its difficulties */
interface Previewed { id: number; map?: number }

let preview: { audio: HTMLAudioElement; set: number } | null = null;
export const previewEvents: Set<() => void> = new Set();
const previewChanged = () => previewEvents.forEach((f) => f());

/** The sources a set's preview can come from, in turn. */
export const previewSources = (s: Previewed): string[] => [
  ...(s.map ? [`https://catboy.best/preview/audio/${s.map}`] : []),
  `https://osu.direct/api/media/preview/set/${s.id}`,
];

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
  const v = store.prefs.volume;
  audio.volume = Math.max(0, Math.min(1, v * v));
  const sources = previewSources(s);
  let at = 0;
  const next = () => {
    if (preview?.audio !== audio) return;
    if (at >= sources.length) {
      stopPreview();
      toast(t("No mirror has a preview of this set"), { kind: "danger", timeout: 3000 });
      return;
    }
    audio.src = sources[at++];
    audio.play().catch(() => {});
  };
  audio.addEventListener("error", next);
  audio.addEventListener("ended", stopPreview);
  preview = { audio, set: s.id };
  next();
  previewChanged();
}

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
