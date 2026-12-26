/* look.ts: how the playfield looks and sounds besides its skin: osu!mania's scroll speed, how loud the hits
 * are and how much of the cover shows behind it. */
import { isLinux } from "../../lib/api";
import { fixed, num } from "../../lib/format";
import { hitsounds } from "../../lib/hitsounds";
import { t } from "../../lib/i18n";
import { changeScrollSpeed, scrollSpeed, scrollsUp } from "../../lib/scroll";
import { setPrefs, store } from "../../lib/store";
import { icon } from "../../ui/icons";
import { showSlider, sliderHtml, useSlider } from "../../ui/slider";

const speedText = (speed: number): string => (Number.isInteger(speed) ? String(speed) : fixed(speed, 1));
const percent = (value: number): string => `${Math.round(value * 100)} %`;
const whole = (value: number): number => Math.round(value * 100) / 100;

export class Look {
  static readonly html = `
    <div class="fs-set fs-scroll">
      <h4>${t("Scroll speed")}</h4>
      <div class="fs-step">
        <button class="icon-btn sm" type="button" data-scroll="-1" data-tip="${t("Slower (F3)")}" aria-label="${t("Slower scroll")}">${icon("minus")}</button>
        <b class="num"></b>
        <button class="icon-btn sm" type="button" data-scroll="1" data-tip="${t("Faster (F4)")}" aria-label="${t("Faster scroll")}">${icon("plus")}</button>
      </div>
      <p class="fs-hint num"></p>
    </div>
    <div class="fs-set fs-loud">
      <h4>${t("Hitsounds")}</h4>
      <div class="fs-slide">${sliderHtml(t("Hitsound volume"))}<b class="num"></b></div>
      <p class="fs-hint"></p>
    </div>
    <div class="fs-set fs-cover"${isLinux ? " hidden" : ""}>
      <h4>${t("Cover behind it")}</h4>
      <div class="fs-slide">${sliderHtml(t("Cover behind it"))}<b class="num"></b></div>
    </div>`;

  private readonly scroll: HTMLElement;
  private readonly loud: HTMLElement;
  private readonly cover: HTMLElement;

  constructor(
    private readonly root: HTMLElement,
    private readonly changed: () => void,
  ) {
    const part = (name: string): HTMLElement => root.querySelector<HTMLElement>(name)!;
    this.scroll = part(".fs-scroll");
    this.loud = part(".fs-loud");
    this.cover = part(".fs-cover");
    useSlider(this.loud.querySelector<HTMLElement>(".pb-vol")!, { move: (value) => this.set({ hitsoundVolume: whole(value) }), now: () => store.prefs.hitsoundVolume });
    useSlider(this.cover.querySelector<HTMLElement>(".pb-vol")!, { move: (value) => this.set({ fieldCover: whole(value) }), now: () => store.prefs.fieldCover });
    this.render();
  }

  private set(prefs: Parameters<typeof setPrefs>[0]): void {
    setPrefs(prefs);
    this.render();
  }

  /** `scrolls`: whether the notes come at a speed you can choose; null while there's no chart. */
  show(scrolls: boolean | null): void {
    this.scroll.hidden = !scrolls;
    this.render(scrolls !== null);
  }

  private render(chart = true): void {
    const { hitsoundVolume, fieldCover } = store.prefs;
    showSlider(this.loud.querySelector<HTMLElement>(".pb-vol")!, hitsoundVolume);
    this.loud.querySelector("b")!.textContent = hitsoundVolume ? percent(hitsoundVolume) : t("Off");
    const own = chart ? hitsounds.custom : null;
    this.loud.querySelector("p")!.textContent = own === null ? "" : own ? t("first the sounds of the beatmap, otherwise those of the skin") : t("from the skin");

    showSlider(this.cover.querySelector<HTMLElement>(".pb-vol")!, fieldCover);
    this.cover.querySelector("b")!.textContent = fieldCover ? percent(fieldCover) : t("Off");
    this.root.style.setProperty("--cover", String(fieldCover));

    const { speed, lazer, ms, slowest, fastest } = scrollSpeed();
    this.scroll.querySelector("b")!.textContent = speedText(speed);
    this.scroll.querySelector<HTMLButtonElement>("[data-scroll='-1']")!.disabled = slowest;
    this.scroll.querySelector<HTMLButtonElement>("[data-scroll='1']")!.disabled = fastest;
    const from =
      store.prefs.scrollSpeed === null
        ? [t("from lazer"), ...(scrollsUp() ? [t("scrolling up")] : [])]
        : [`<button class="fs-link" type="button" data-scroll="lazer">${t("back to lazer's {name}", { name: speedText(lazer) })}</button>`];
    this.scroll.querySelector("p")!.innerHTML = [`${num(Math.round(ms))} ms`, ...from].join(" · ");
  }

  click(target: Element): boolean {
    const step = target.closest<HTMLElement>("[data-scroll]")?.dataset.scroll;
    if (step) this.faster(step === "lazer" ? null : Number(step));
    return !!step;
  }

  /** osu!mania's notes a step faster or slower, or as in osu!lazer. */
  faster(step: number | null): void {
    if (this.scroll.hidden) return;
    changeScrollSpeed(step);
    this.render();
    this.changed();
  }
}
