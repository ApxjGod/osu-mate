/* volume.ts: the song's volume, wherever it can be changed. All of them show the same. */
import { t } from "../lib/i18n";
import { events, store } from "../lib/store";
import { player } from "../player";
import { icon } from "./icons";
import { showSlider, sliderHtml, useSlider } from "./slider";

/** what it was before it was muted */
let loud = 0.6;

export const volumeHtml = (): string => `<button class="pb-btn pb-mute" type="button"></button>${sliderHtml(t("Volume"))}`;

/** Makes the volume control in `host` work. */
export function bindVolume(host: ParentNode): void {
  const mute = host.querySelector<HTMLButtonElement>(".pb-mute")!;
  const track = host.querySelector<HTMLElement>(".pb-mute + .pb-vol")!;
  const show = (): void => {
    const { volume } = store.prefs;
    if (volume) loud = volume;
    showSlider(track, volume);
    mute.innerHTML = icon(!volume ? "volume-off" : volume < 0.45 ? "volume-low" : "volume");
    mute.dataset.tip = volume ? t("Mute") : t("Unmute");
    mute.setAttribute("aria-label", mute.dataset.tip);
  };
  useSlider(track, { move: (value) => player.setVolume(value), now: () => store.prefs.volume }, [track, mute]);
  mute.addEventListener("click", () => player.setVolume(store.prefs.volume ? 0 : loud));
  events.on("prefs", (changed) => "volume" in changed && show());
  show();
}
