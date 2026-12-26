/* seek.ts: the bar along the player that shows where the song is, and takes you elsewhere in it. */
import { duration } from "../lib/format";
import { t } from "../lib/i18n";
import { player } from "../player";
import { along, useSlider } from "./slider";

export const seekHtml = `
  <div class="pb-seek" role="slider" aria-label="${t("Seek")}" tabindex="0">
    <div class="pb-seek-track"><div class="pb-seek-fill"></div></div>
    <div class="pb-seek-head"></div>
    <div class="pb-seek-tip num"></div>
  </div>`;

/** what an arrow key skips, s */
const SKIP = 5;

/** Makes a bar work; `held` is told where it's being dragged to, and when that's over. */
export function bindSeek(bar: HTMLElement, held: (time: string, done: boolean) => void): void {
  const { audio } = player;
  const length = (): number => (Number.isFinite(audio.duration) ? audio.duration : 0);
  const time = (part: number): string => duration((part * length() * 1000) / player.rate);
  useSlider(bar, {
    ready: () => !!player.now,
    move: (part, done) => {
      bar.style.setProperty("--p", `${part * 100}%`);
      if (done) player.seek(part);
      held(time(part), done);
    },
  });
  const tip = bar.querySelector<HTMLElement>(".pb-seek-tip")!;
  bar.addEventListener("pointermove", (event) => {
    const part = along(bar, event);
    tip.textContent = time(part);
    tip.style.setProperty("--x", `${part * 100}%`);
  });
  bar.addEventListener("keydown", ({ key }) => {
    if (key !== "ArrowLeft" && key !== "ArrowRight") return;
    audio.currentTime = Math.min(length(), Math.max(0, audio.currentTime + (key === "ArrowLeft" ? -SKIP : SKIP)));
  });
}
