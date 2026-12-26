/* The player in the whole window: the song as a picture that moves with it (visual.ts), or the difficulty on
 * its playfield (field.ts). */
import { thumbUrl } from "../../lib/api";
import { startAnalyser } from "../../lib/eq";
import { displayArtist, displayTitle, duration, fixed, MODE_LABEL } from "../../lib/format";
import { t } from "../../lib/i18n";
import type { Section } from "../../lib/practice";
import { setPrefs, store } from "../../lib/store";
import { follow } from "../../lib/tosu-follow";
import type { PatternName } from "../../lib/types";
import { player } from "../../player";
import { attachSegIndicator, reduceMotion } from "../../ui/controls";
import { icon } from "../../ui/icons";
import { pressEach } from "../../ui/press";
import { bindSeek, seekHtml } from "../../ui/seek";
import { softArt, softArtByHand } from "../../ui/soft-art";
import { Texts } from "../../ui/texts";
import { bindVolume, volumeHtml } from "../../ui/volume";
import { FieldView } from "./field";
import { Meter } from "./meter";
import { Timeline } from "./timeline";
import { VisualView } from "./visual";
import type { WatchedEntry } from "./replay";

export type FullscreenMode = "visual" | "field";

/** without the mouse moving, the bars go after this, ms */
const RESTS = 3000;
/** what an arrow key skips, s */
const SKIP = 5;
/** as long as it takes to fade (fullscreen.css), ms */
const FADE = 240;
/** no step is longer than this, however long it was hidden, s */
const LONGEST = 0.1;

const HTML = `
  <div class="fs-bg" aria-hidden="true"><img alt="" /></div>
  <canvas class="fs-vis" aria-hidden="true"></canvas>
  <header class="fs-top" data-tauri-drag-region>
    <div class="fs-left" data-tauri-drag-region>
      <button class="fs-exit" type="button" data-do="exit" data-tip="Esc">${icon("arrow-left")}<span>${t("Back")}</span></button>
      <div class="fs-now" data-tauri-drag-region><b data-live="title" data-tauri-drag-region></b><small data-live="artist" data-tauri-drag-region></small></div>
    </div>
    <div class="seg-pill fs-modes" role="tablist" aria-label="${t("View")}">
      <button type="button" role="tab" data-mode="visual">${t("Visualizer")}</button>
      <button type="button" role="tab" data-mode="field">${t("Playfield")}</button>
    </div>
    <div class="fs-right">
      ${VisualView.tools}
      <button class="icon-btn fs-side-btn" type="button" data-do="side" data-tip="${t("Panel (H)")}" aria-label="${t("Panel")}">${icon("sidebar")}</button>
    </div>
  </header>
  <main class="fs-body">
    <output class="fs-meter num" aria-hidden="true" hidden></output>
    ${VisualView.panel}
    ${FieldView.stage}
    ${FieldView.side}
  </main>
  <footer class="fs-bar">
    ${Timeline.html}
    ${seekHtml}
    <div class="fs-row">
      <span class="fs-time num"><span data-live="at"></span> / <span data-live="length"></span><b data-live="rate"></b></span>
      <div class="fs-buttons">
        <button class="pb-btn pb-skip pb-prev" type="button" data-do="prev" data-tip="${t("Previous")}" aria-label="${t("Previous")}">${icon("skip-back")}</button>
        <button class="pb-play" type="button" data-do="play" aria-label="${t("Play")}"></button>
        <button class="pb-btn pb-skip pb-next" type="button" data-do="next" data-tip="${t("Next")}" aria-label="${t("Next")}">${icon("skip-forward")}</button>
      </div>
      <div class="fs-volume">${volumeHtml()}</div>
    </div>
  </footer>`;

class Fullscreen {
  readonly root = document.createElement("div");
  readonly field: FieldView;
  private readonly visual: VisualView;
  private readonly meter: Meter;
  private readonly texts: Texts;
  private mode: FullscreenMode = "visual";
  private open_ = false;
  /** what it listens to while it's open */
  private listening: (() => void)[] = [];
  private asked = 0;
  private last = 0;
  private resting = 0;
  private held = false;
  /** where the window's buttons were */
  private buttonsHome: Element | null = null;

  constructor() {
    const { root } = this;
    root.className = "fs";
    root.hidden = true;
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-label", t("Now playing, fullscreen"));
    root.innerHTML = HTML;
    document.body.append(root);

    const kick = (): void => this.kick();
    this.texts = new Texts(root);
    this.visual = new VisualView(root, kick);
    this.field = new FieldView(root, kick);
    this.meter = new Meter(root, root.querySelector(".fs-meter")!, {
      open: () => this.open_,
      showing: () => (this.mode === "visual" ? this.visual.about : `playfield, ${MODE_LABEL[this.field.mode as 0] ?? "?"}`),
    });
    bindVolume(root.querySelector(".fs-volume")!);
    bindSeek(root.querySelector(".pb-seek")!, (at, done) => {
      this.held = !done;
      this.texts.set({ at });
    });
    for (const pills of root.querySelectorAll<HTMLElement>(".fs-modes, .fs-pages, .rate-presets")) attachSegIndicator(pills);
    const cover = root.querySelector<HTMLImageElement>(".fs-bg img")!;
    cover.addEventListener("load", () => cover.classList.add("loaded"));
    root.addEventListener("pointermove", () => this.wake());
    root.addEventListener("keydown", () => this.wake());
    root.addEventListener("click", ({ target }) => this.click(target as Element));
    root.classList.toggle("side-off", !store.prefs.fieldSide);
  }

  // ── coming and going ───────────────────────────────────────────────────────

  get isOpen(): boolean {
    return this.open_;
  }

  /** The end of a map takes this much longer to watch, ms. */
  finaleLeft(): number {
    return this.open_ && this.mode === "visual" ? this.visual.finaleLeft() : 0;
  }

  show(mode?: FullscreenMode): void {
    if (!player.now) return;
    if (!this.open_) this.open();
    this.setMode(mode ?? store.prefs.fullscreenMode);
  }

  private open(): void {
    const { root } = this;
    this.open_ = true;
    root.hidden = false;
    this.behind(false);
    // it covers the window's own bar, so its buttons come along
    const buttons = document.querySelector(".win-controls");
    this.buttonsHome = buttons?.parentElement ?? null;
    if (buttons) root.querySelector(".fs-right")!.append(buttons);
    requestAnimationFrame(() => root.classList.toggle("on", this.open_));
    startAnalyser();

    const { audio, bus } = player;
    const heard = new AbortController();
    for (const change of ["seeked", "durationchange"]) audio.addEventListener(change, () => this.kick(), heard);
    window.addEventListener("resize", () => this.kick(), heard);
    window.addEventListener("keydown", (event) => this.key(event), { capture: true, signal: heard.signal });
    this.listening = [
      () => heard.abort(),
      bus.on("track", () => this.track()),
      bus.on("state", () => this.wake()),
      bus.on("rate", () => {
        this.field.rate();
        this.kick();
      }),
      bus.on("mods", () => {
        this.field.track();
        this.kick();
      }),
    ];
    this.track();
    root.querySelector<HTMLElement>(".fs-exit")!.focus({ preventScroll: true });
  }

  close(): void {
    if (!this.open_) return;
    const { root } = this;
    this.open_ = false;
    cancelAnimationFrame(this.asked);
    this.asked = 0;
    clearTimeout(this.resting);
    for (const stop of this.listening.splice(0)) stop();
    this.field.setActive(false);
    root.classList.remove("on", "idle");
    this.behind(true);
    const buttons = root.querySelector(".win-controls");
    if (buttons) this.buttonsHome?.append(buttons);
    setTimeout(() => (root.hidden = !this.open_), reduceMotion() ? 0 : FADE);
  }

  /** The app behind it: out of sight and out of reach, so that keys hit along with a song do nothing there. */
  private behind(on: boolean): void {
    document.body.classList.toggle("fs-open", !on);
    const app = document.getElementById("app");
    if (app) app.inert = !on;
  }

  private setMode(mode: FullscreenMode): void {
    this.mode = mode;
    this.root.dataset.mode = mode;
    pressEach(this.root.querySelector(".fs-modes")!, "mode", (name) => name === mode);
    if (store.prefs.fullscreenMode !== mode) setPrefs({ fullscreenMode: mode });
    this.field.setActive(mode === "field");
    this.wake();
  }

  private track(): void {
    const { now } = player;
    const { snap, prefs } = store;
    if (!now || !snap) return this.close();
    const set = snap.sets[now.set];
    const map = snap.maps[now.map];
    const [title, artist] = [displayTitle(set, prefs.unicode), displayArtist(set, prefs.unicode)];
    this.texts.set({ title, artist: [artist, map?.version].filter(Boolean).join(" · ") });
    const version = [map?.version, `mapped by ${set.creator}`].filter(Boolean).join(" · ");
    this.visual.setTrack({ bg: now.bg ?? null, mapId: map?.id ?? null, title, artist, version });
    this.field.track();
    void this.cover(now.bg);
    this.kick();
  }

  private async cover(bg?: string): Promise<void> {
    const img = this.root.querySelector<HTMLImageElement>(".fs-bg img")!;
    img.classList.remove("loaded");
    img.removeAttribute("src");
    if (!bg) return;
    const url = thumbUrl(bg, 360);
    // on Linux the page's own blur is too slow (soft-art.ts)
    const soft = softArtByHand ? await softArt(url, { saturate: 1.25, brightness: 0.42 }) : null;
    if (player.now?.bg === bg) img.src = soft?.toDataURL() ?? url;
  }

  // ── every frame ────────────────────────────────────────────────────────────

  private kick(): void {
    if (this.open_) this.asked ||= requestAnimationFrame((now) => this.frame(now));
  }

  private frame(now: number): void {
    this.asked = 0;
    if (!this.open_) return;
    const seconds = this.last ? Math.min(LONGEST, (now - this.last) / 1000) : 1 / 60;
    this.transport();
    const began = performance.now();
    let more = player.playing;
    if (!this.meter.leavesOut("drawing")) {
      if (this.mode === "field") this.field.draw(this.meter.leavesOut("panel"));
      else more = this.visual.draw(seconds) || more;
    }
    this.meter.frame(performance.now() - began, () => this.field.clockBack());
    this.last = more ? now : 0;
    if (more) this.kick();
  }

  private transport(): void {
    const { audio, playing, rate } = player;
    const length = Number.isFinite(audio.duration) ? audio.duration : 0;
    const text = (seconds: number): string => duration((seconds * 1000) / rate);
    this.root.classList.toggle("playing", playing);
    const play = this.root.querySelector(".pb-play")!;
    const label = playing ? t("Pause") : t("Play");
    if (play.getAttribute("aria-label") !== label) play.setAttribute("aria-label", label);
    this.texts.set({ length: text(length), rate: rate === 1 ? "" : `${fixed(rate, 2)}×` });
    if (this.held) return;
    this.texts.set({ at: text(audio.currentTime) });
    this.root.querySelector<HTMLElement>(".pb-seek")!.style.setProperty("--p", `${length ? (audio.currentTime / length) * 100 : 0}%`);
  }

  /** The bars are there; left alone while something plays, they go. */
  private wake(): void {
    this.root.classList.remove("idle");
    clearTimeout(this.resting);
    if (!this.open_) return;
    this.kick();
    this.resting = window.setTimeout(() => {
      const beside = this.mode === "visual" ? this.visual.settingsOpen : store.prefs.fieldSide;
      if (player.playing && !beside && !document.querySelector(".menu")) this.root.classList.add("idle");
    }, RESTS);
  }

  // ── what you do ────────────────────────────────────────────────────────────

  private click(target: Element): void {
    const mode = target.closest<HTMLElement>(".fs-modes [data-mode]")?.dataset.mode;
    if (mode) return this.setMode(mode as FullscreenMode);
    const what = target.closest<HTMLElement>("[data-do]")?.dataset.do;
    if (what === "exit") this.close();
    else if (what === "side") this.toggleSide();
    else if (what === "play") player.toggle();
    else if (what === "prev") player.prev();
    else if (what === "next") player.next();
    else if (!this.visual.click(target)) this.field.click(target);
    this.wake();
  }

  /** Everything beside the playfield, or only that. */
  private toggleSide(): void {
    const on = !store.prefs.fieldSide;
    setPrefs({ fieldSide: on });
    this.root.classList.toggle("side-off", !on);
    this.wake();
  }

  private key(event: KeyboardEvent): void {
    // a menu or another window over it has its own keys
    if (document.querySelector(".menu, .modal-backdrop")) return;
    if (this.meter.key(event) || this.shortcut(event)) {
      event.preventDefault();
      event.stopPropagation();
      this.wake();
    }
  }

  private shortcut({ key, target, shiftKey, ctrlKey, altKey, metaKey }: KeyboardEvent): boolean {
    const field = this.mode === "field";
    const at = target as Element;
    if (key === "Escape") this.close();
    else if (field && (key === "F3" || key === "F4")) this.field.look.faster(key === "F3" ? -1 : 1);
    else if (ctrlKey || altKey || metaKey || at.closest("input, textarea")) return false;
    else if (field && key.toLowerCase() === "h") this.toggleSide();
    else if (!field && key.toLowerCase() === "v") this.visual.turn(shiftKey ? -1 : 1);
    else if ((key === "ArrowLeft" || key === "ArrowRight") && !at.closest("[role='slider']")) {
      const { audio } = player;
      const to = audio.currentTime + (key === "ArrowLeft" ? -SKIP : SKIP);
      audio.currentTime = Math.max(0, Number.isFinite(audio.duration) ? Math.min(audio.duration, to) : to);
    } else return false;
    return true;
  }
}

/** Only made once it's needed. */
let made: Fullscreen | null = null;
const fullscreen = (): Fullscreen => (made ??= new Fullscreen());

export const openFullscreen = (mode?: FullscreenMode): void => fullscreen().show(mode);
export const closeFullscreen = (): void => made?.close();
export const fullscreenOpen = (): boolean => made?.isOpen ?? false;
/** ms until the visualizer is done with the end of a map. */
export const finaleLeft = (): number => made?.finaleLeft() ?? 0;

/** Plays a difficulty on its playfield, after `ask` told that what to do with it. */
function playOnField(index: number, ask: (field: FieldView, mapId: string) => void): void {
  const map = store.snap?.maps[index];
  if (!map) return;
  // the player may be following osu!: now it's for this
  follow.yieldPlayer();
  ask(fullscreen().field, map.id);
  if (player.now?.set === map.set) player.selectMap(index);
  else player.playSet(map.set, index);
  openFullscreen("field");
}

/** Practises a difficulty: a part of it, or its hardest one, of one pattern if you like. */
export function practiceChart(index: number, { rate, pattern, section }: { rate?: number; pattern?: PatternName | null; section?: Section } = {}): void {
  playOnField(index, (field, mapId) => field.practice.ask({ mapId, pattern, section }));
  if (rate) player.setRate(rate);
}

/** Watches a replay of a difficulty. */
export function watchPlay(index: number, entry: WatchedEntry): void {
  playOnField(index, (field, mapId) => {
    // a part that starts over again and again would be in the way
    field.practice.stop(mapId);
    field.replays.ask(mapId, entry);
  });
}
