/* player-bar.ts: the song that plays, along the bottom of the app. */
import { thumbUrl } from "../lib/api";
import { displayArtist, displayTitle, duration, esc, fixed } from "../lib/format";
import { t } from "../lib/i18n";
import { useMediaKeys } from "../lib/media-keys";
import { go } from "../lib/router";
import { events, store } from "../lib/store";
import type { RepeatMode } from "../lib/types";
import { player } from "../player";
import { setSongArt } from "../ui/content-art";
import { reduceMotion } from "../ui/controls";
import { icon, type IconName } from "../ui/icons";
import { press } from "../ui/press";
import { bindSeek, seekHtml } from "../ui/seek";
import { Texts } from "../ui/texts";
import { bindVolume, volumeHtml } from "../ui/volume";
import { setMenu } from "./actions";

const button = (act: string, name: IconName, label: string, more = ""): string =>
  `<button class="pb-btn ${more}" type="button" data-act="${act}" data-tip="${label}" aria-label="${label}">${icon(name)}</button>`;

const HTML = `
  ${seekHtml}
  <div class="pb-row">
    <div class="pb-left">
      <button class="pb-art" type="button" data-act="open" data-tip="${t("Open beatmap set")}" aria-label="${t("Open beatmap set")}"></button>
      <div class="pb-meta">
        <button class="pb-title" type="button" data-act="open" data-live="title"></button>
        <div class="pb-artist" data-live="artist"></div>
        <div class="pb-time num"><span data-live="at">0:00</span> / <span data-live="length">0:00</span><button class="pb-rate" type="button" data-act="normal" data-live="rate" data-tip="${t("Back to normal speed")}"></button></div>
      </div>
    </div>
    <div class="pb-center">
      ${button("shuffle", "shuffle", t("Shuffle"))}
      ${button("prev", "skip-back", t("Previous"), "pb-skip pb-prev")}
      <button class="pb-play" type="button" data-act="play" aria-label="${t("Play")}"></button>
      ${button("next", "skip-forward", t("Next"), "pb-skip pb-next")}
      ${button("repeat", "repeat", t("Repeat"))}
    </div>
    <div class="pb-right">
      ${volumeHtml()}
      ${button("full", "fullscreen", t("Fullscreen"))}
      ${button("more", "more-vert", t("More"))}
      ${button("close", "x", t("Close player"))}
    </div>
  </div>`;

const REPEATS: Record<RepeatMode, string> = { off: t("Repeat: off"), all: t("Repeat: list"), one: t("Repeat: this song") };

export function mountPlayerBar(host: HTMLElement, { onFullscreen }: { onFullscreen: () => void }): void {
  host.innerHTML = HTML;
  const act = (name: string): HTMLButtonElement => host.querySelector<HTMLButtonElement>(`[data-act="${name}"]`)!;
  const { audio, bus } = player;
  const texts = new Texts(host);
  const art = host.querySelector<HTMLElement>(".pb-art")!;
  const seek = host.querySelector<HTMLElement>(".pb-seek")!;
  let held = false;
  let set = -1;

  // ── the song ──
  const song = (): void => {
    const { now } = player;
    const { snap, prefs } = store;
    document.body.classList.toggle("has-player", !!now);
    setSongArt(now?.bg ? thumbUrl(now.bg, 360) : null);
    if (!now || !snap) {
      set = -1;
      return;
    }
    const about = snap.sets[now.set];
    const version = snap.maps[now.map]?.version;
    const title = displayTitle(about, prefs.unicode);
    texts.set({ title });
    host.querySelector<HTMLElement>(".pb-title")!.dataset.tip = title;
    texts.html("artist", esc(displayArtist(about, prefs.unicode)) + (version ? `<span class="pb-diff">${esc(version)}</span>` : ""));
    picture(now.bg, now.set !== set);
    set = now.set;
  };

  /** The new cover comes in over the old one, with the title behind it. */
  const picture = (bg: string | undefined, other: boolean): void => {
    const src = bg ? thumbUrl(bg, 160) : "";
    const old = [...art.children];
    if (old.at(-1)?.getAttribute("src") === src) return;
    const cover = new Image();
    cover.alt = "";
    cover.addEventListener("error", () => cover.remove());
    if (src) cover.src = src;
    art.append(cover);
    const gone = (): void => old.forEach((image) => image.remove());
    if (reduceMotion() || !other) return gone();
    cover.animate({ opacity: [0, 1], scale: ["1.25", "1"] }, { duration: 420, easing: "cubic-bezier(.22, 1, .36, 1)" }).finished.then(gone, gone);
    host.querySelector(".pb-meta")!.animate({ opacity: [0, 1], translate: ["-12px", "0"] }, { duration: 420, easing: "cubic-bezier(.22, 1, .36, 1)" });
  };

  // ── how it plays ──
  const time = (): void => {
    const length = Number.isFinite(audio.duration) ? audio.duration : 0;
    const text = (seconds: number): string => duration((seconds * 1000) / player.rate);
    texts.set({ length: text(length) });
    if (held) return;
    texts.set({ at: text(audio.currentTime) });
    seek.style.setProperty("--p", `${length ? (audio.currentTime / length) * 100 : 0}%`);
    seek.setAttribute("aria-valuenow", String(Math.round(audio.currentTime)));
  };
  const speed = (): void => {
    const { rate, pitch } = player;
    const by = `${fixed(rate, 2)}×`;
    texts.set({ rate: rate === 1 ? "" : pitch ? `${rate > 1 ? "NC" : "DC"} ${by}` : by });
    act("normal").setAttribute("aria-label", t("Playing at {rate}×, back to normal speed", { rate: fixed(rate, 2) }));
    time();
  };
  const state = (): void => {
    host.classList.toggle("playing", player.playing);
    act("play").setAttribute("aria-label", player.playing ? t("Pause") : t("Play"));
  };
  const order = (): void => {
    const { shuffle, repeat, unicode } = store.prefs;
    press(host, "[data-act='shuffle']", shuffle);
    press(host, "[data-act='repeat']", repeat !== "off");
    act("shuffle").dataset.tip = shuffle ? t("Shuffle: on") : t("Shuffle: off");
    act("repeat").dataset.tip = REPEATS[repeat];
    act("repeat").innerHTML = icon(repeat === "one" ? "repeat-one" : "repeat");
    const next = player.upNext;
    const about = next === null ? undefined : store.snap?.sets[next];
    act("next").disabled = next === null;
    act("next").dataset.tip = about ? t("Next: {title}", { title: displayTitle(about, unicode) }) : t("Next");
  };

  bus.on("track", song);
  bus.on("state", state);
  bus.on("queue", order);
  bus.on("rate", speed);
  audio.addEventListener("timeupdate", time);
  audio.addEventListener("durationchange", time);
  events.on("prefs", (changed) => {
    if (!("unicode" in changed)) return;
    song();
    order();
  });

  // ── what you do ──
  const acts: Record<string, (at: HTMLElement) => void> = {
    open: () => player.now && store.snap && go({ name: "set", id: store.snap.sets[player.now.set].id }),
    normal: () => player.setRate(1),
    shuffle: () => player.toggleShuffle(),
    repeat: () => player.cycleRepeat(),
    prev: () => player.prev(),
    play: () => player.toggle(),
    next: () => player.next(),
    full: onFullscreen,
    more: (at) => player.now && setMenu(at, player.now.set, player.now.map, { onSearch: (query) => events.emit("search", query) }),
    close: () => player.stop(),
  };
  host.addEventListener("click", ({ target }) => {
    const at = (target as Element).closest<HTMLElement>("[data-act]");
    if (at) acts[at.dataset.act!](at);
  });
  bindVolume(host);
  bindSeek(seek, (at, done) => {
    held = !done;
    texts.set({ at });
  });
  window.addEventListener("keydown", (event) => {
    if (event.code !== "Space" || event.repeat || event.defaultPrevented || !player.now) return;
    // where a space means something else
    if ((event.target as Element).closest("input, textarea, [contenteditable], button, [role='slider']")) return;
    event.preventDefault();
    player.toggle();
  });
  useMediaKeys();
  state();
  order();
}
