/* visual.ts: the visualizer, with its style in the bar above and its settings beside. */
import { t } from "../../lib/i18n";
import type { VisStyle } from "../../lib/types";
import { createSelect, type SelectHandle } from "../../ui/controls";
import { icon } from "../../ui/icons";
import { setVis, visPrefs } from "../vis/host";
import { bindPanel, panelHtml } from "../vis/panel";
import { STYLES, Visualizer } from "../vis/visualizer";
import { windowHost } from "../vis/window-host";

export class VisualView {
  static readonly tools = `
    <div class="fs-vis-tools">
      <span class="fs-style-host"></span>
      <button class="icon-btn fs-tune" type="button" data-tip="${t("Customize the visualizer")}" aria-label="${t("Customize the visualizer")}" aria-expanded="false">${icon("sliders")}</button>
    </div>`;
  static readonly panel = `<aside class="fs-vis-panel" aria-label="${t("Visualizer settings")}" hidden>${panelHtml()}</aside>`;

  private readonly vis: Visualizer;
  private readonly panel: HTMLElement;
  private readonly styles: SelectHandle<VisStyle>;
  private map: string | null = null;
  private readonly showSettings: () => void;

  constructor(
    private readonly root: HTMLElement,
    private readonly kick: () => void,
  ) {
    this.vis = new Visualizer(root.querySelector<HTMLCanvasElement>(".fs-vis")!, kick, windowHost);
    this.panel = root.querySelector(".fs-vis-panel")!;
    this.showSettings = bindPanel(this.panel, () => this.changed());
    const options = STYLES.map(({ id, name }) => ({ value: id, label: name }));
    this.styles = createSelect(options, visPrefs().style, (style) => this.setStyle(style), { className: "fs-style", tip: t("Visualizer style (V)") });
    root.querySelector(".fs-style-host")!.replaceWith(this.styles.el);
  }

  private changed(): void {
    this.styles.value = visPrefs().style;
    this.vis.sync();
    this.kick();
  }

  private setStyle(style: VisStyle): void {
    setVis({ style });
    this.showSettings();
    this.changed();
  }

  /** The next style, or the one before. */
  turn(by: 1 | -1): void {
    const now = STYLES.findIndex(({ id }) => id === visPrefs().style);
    this.setStyle(STYLES[(now + by + STYLES.length) % STYLES.length].id);
  }

  /** What plays now. */
  setTrack(track: { bg: string | null; mapId: string | null; title: string; artist: string; version: string }): void {
    const { shuffle, style } = visPrefs();
    if (shuffle && this.map && track.mapId !== this.map) {
      const others = STYLES.filter(({ id }) => id !== style);
      this.setStyle(others[Math.floor(Math.random() * others.length)].id);
    }
    this.map = track.mapId;
    this.vis.setTrack(track);
  }

  get settingsOpen(): boolean {
    return !this.panel.hidden;
  }

  toggleSettings(open = this.panel.hidden): void {
    this.panel.hidden = !open;
    this.root.querySelector(".fs-tune")!.setAttribute("aria-expanded", String(open));
    if (open) this.showSettings();
  }

  /** ms that what it does at the end of a map still takes. */
  finaleLeft(): number {
    return this.vis.finaleLeft();
  }

  /** Draws a frame; whether there's more to come even if nothing plays. */
  draw(seconds: number): boolean {
    const { style } = visPrefs();
    this.root.dataset.vis = style;
    // it's behind the bars, but what matters stays clear of them; the lower one may be on its way out
    const bar = this.root.querySelector<HTMLElement>(".fs-bar")!;
    const top = this.root.querySelector<HTMLElement>(".fs-top")!.offsetHeight;
    const bottom = bar.offsetHeight;
    const drop = Math.min(bottom, Math.max(0, bar.getBoundingClientRect().top - bar.offsetTop));
    return this.vis.frame(seconds, { top, bottom, drop });
  }

  click(target: Element): boolean {
    if (target.closest(".fs-tune")) this.toggleSettings();
    else if (target.closest(".vp-close")) this.toggleSettings(false);
    else return false;
    return true;
  }

  get about(): string {
    return `visualizer, ${visPrefs().style}`;
  }
}
