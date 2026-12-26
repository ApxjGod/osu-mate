/* preview.ts: the short sample osu! has of every set. One plays at a time, and never together with the player. */
import { t } from "../lib/i18n";
import { events, store } from "../lib/store";
import { player } from "../player";
import { toast } from "./controls";

/** ms a server has to start playing before the next one is tried */
export const PATIENCE = 6000;
const SERVERS = [(set: number) => `https://b.ppy.sh/preview/${set}.mp3`, (set: number) => `https://osu.direct/api/media/preview/set/${set}`];
export const previewSources = ({ id }: { id: number }): string[] => SERVERS.map((url) => url(id));

/** Told whenever a sample starts or ends. */
export const previewEvents = new Set<() => void>();

/** As loud as the player at the same setting, but with a floor: there may be no slider in sight. */
export function previewVolume(): number {
  const set = Math.min(1, Math.max(0, store.prefs.volume));
  return set * Math.max(set, 0.5);
}
/** Someone who hears nothing should know why. */
export function tellMuted(): void {
  if (!(store.prefs.volume > 0)) toast(t("osu!mate's volume is at 0. Turn it up in the player."), { timeout: 5000 });
}

/** One set's sample, from the first server that has it. */
class Sample {
  private readonly sound = new Audio();
  private readonly servers: string[];
  private patience = 0;

  constructor(readonly set: number) {
    this.servers = previewSources({ id: set });
    this.louder();
    this.sound.onplaying = () => clearTimeout(this.patience);
    this.sound.onerror = () => this.tryNext();
    this.sound.onended = () => swap(null);
  }
  tryNext(): void {
    clearTimeout(this.patience);
    const url = this.servers.shift();
    if (!url) {
      swap(null);
      toast(t("This set's preview couldn't be loaded"), { kind: "danger", timeout: 3000 });
      return;
    }
    this.patience = window.setTimeout(() => this.tryNext(), PATIENCE);
    this.sound.src = url;
    // a server without it is an "error" event, which has been seen to
    void this.sound.play().catch(() => undefined);
  }
  louder(): void {
    this.sound.volume = previewVolume();
  }
  end(): void {
    clearTimeout(this.patience);
    this.sound.onplaying = this.sound.onerror = this.sound.onended = null;
    this.sound.pause();
    // otherwise it goes on loading
    this.sound.removeAttribute("src");
    this.sound.load();
  }
}

let current: Sample | null = null;
function swap(to: Sample | null): void {
  if (to === current) return;
  current?.end();
  current = to;
  to?.tryNext();
  for (const tell of previewEvents) tell();
}

export const previewing = (set: number): boolean => current?.set === set;
export const stopPreview = (): void => swap(null);
/** Starts a set's sample, or stops it if it's the one that plays. */
export function playPreview({ id }: { id: number }): void {
  if (previewing(id)) return swap(null);
  if (player.playing) player.toggle();
  tellMuted();
  swap(new Sample(id));
}

player.bus.on("state", (playing) => void (playing && swap(null)));
events.on("prefs", (changed) => void ("volume" in changed && current?.louder()));

/** Shows on the cards of sets (data-set) in `el` which one plays. */
export function syncPreviews(el: HTMLElement): void {
  for (const button of el.querySelectorAll<HTMLElement>(".br-play")) {
    const card = button.closest<HTMLElement>("[data-set]");
    if (!card) continue;
    const on = previewing(Number(card.dataset.set));
    const label = on ? t("Stop the preview") : t("Play the preview");
    card.classList.toggle("playing", on);
    button.setAttribute("aria-label", label);
    button.dataset.tip = label;
  }
}
