/* quiz.ts — "Guess the song": a few seconds out of a song (one of osu!'s well-known ones, or the
 * library's), four titles to pick from. Its own sound, so the player keeps its place (it pauses meanwhile). */
import { fileUrl, thumbUrl } from "../lib/api";
import { displayArtist, displayTitle, esc, num } from "../lib/format";
import { count, keep, kept } from "../lib/kept";
import { store } from "../lib/store";
import type { webMaps } from "../lib/web-maps";
import { previewSources, stopPreview } from "../ui/preview";
import { player } from "../player";
import { toast } from "../ui/controls";
import { icon } from "../ui/icons";
import { t } from "../lib/i18n";

/** ms of a song played at most */
const LISTEN = 15_000;
/** osu!'s most played difficulties the songs come from: nobody knows all of them */
const KNOWN = 3000;

interface Song {
  title: string;
  artist: string;
  /** a cover, and where to hear it: tried in turn */
  art?: string;
  sound: string[];
  /** ms into the file; a preview starts at its beginning */
  from: number | null;
}

export class Quiz {
  readonly el = document.createElement("div");
  private audio: HTMLAudioElement | null = null;
  private stopAt = 0;
  private choices: Song[] = [];
  private right = -1;
  private picked: number | null = null;
  private row = 0;

  constructor(private web: () => ReturnType<typeof webMaps>) {
    this.el.className = "quiz";
    this.el.addEventListener("click", (e) => {
      const b = (e.target as Element).closest<HTMLElement>("[data-pick], [data-next]");
      if (!b) return;
      if (b.dataset.pick && this.picked === null) this.answer(+b.dataset.pick);
      else if (b.dataset.next !== undefined) this.next();
    });
    this.render();
  }

  stop(): void {
    clearTimeout(this.stopAt);
    this.audio?.pause();
    this.audio = null;
  }

  private next(): void {
    const songs = this.songs();
    if (!songs) return void toast(t("Loading osu!'s maps…"));
    const titles = new Set<string>();
    const take: Song[] = [];
    for (let n = 0; take.length < 4 && n < 400; n++) {
      const song = songs[Math.floor(Math.random() * songs.length)]?.();
      const title = song?.title.toLowerCase();
      if (!song || !title || titles.has(title)) continue;
      titles.add(title);
      take.push(song);
    }
    if (take.length < 4) return void toast(t("The quiz needs at least four songs in your library."));
    const right = take[0];
    this.choices = take.sort(() => Math.random() - 0.5);
    this.right = this.choices.indexOf(right);
    this.picked = null;
    this.play();
    this.render();
  }

  /** What can be asked for; null while osu!'s maps are still coming. */
  private songs(): (() => Song)[] | null {
    const { source, rows } = this.web();
    if (source === "loading") return null;
    if (source === "web") {
      this.known = this.knownOf === rows ? this.known : [...rows].sort((a, b) => b.web.plays - a.web.plays).slice(0, KNOWN);
      this.knownOf = rows;
      return this.known.map(({ web: w }) => () => ({ title: w.title, artist: w.artist, art: `https://assets.ppy.sh/beatmaps/${w.set}/covers/card@2x.jpg`, sound: previewSources({ id: w.set, map: w.beatmap }), from: null }));
    }
    const unicode = store.prefs.unicode;
    return (store.snap?.sets ?? []).filter((s) => s.audio && s.maps.length).map((s) => () => ({
      title: displayTitle(s, unicode), artist: displayArtist(s, unicode), art: s.bg ? thumbUrl(s.bg, 360) : undefined, sound: [fileUrl(s.audio!)], from: s.preview ?? 0,
    }));
  }
  private known: ReturnType<typeof webMaps>["rows"] = [];
  private knownOf: unknown = null;

  private play(): void {
    this.stop();
    stopPreview();
    if (player.playing) player.toggle();
    const song = this.choices[this.right];
    const a = new Audio();
    a.volume = store.prefs.volume;
    if (song.from !== null) a.addEventListener("loadedmetadata", () => {
      const from = song.from! / 1000;
      a.currentTime = from > 0 && from < a.duration - 5 ? from : a.duration * 0.35;
    }, { once: true });
    let at = 0;
    const next = () => {
      if (this.audio !== a) return;
      if (at >= song.sound.length) return void toast(t("That song couldn't be played. Skip to the next one."));
      a.src = song.sound[at++];
      a.play().catch(() => {});
    };
    a.addEventListener("error", next);
    this.audio = a;
    next();
    this.stopAt = window.setTimeout(() => this.stop(), LISTEN);
  }

  private answer(i: number): void {
    this.picked = i;
    if (i === this.right) {
      this.row++;
      count("quiz");
      if (this.row > (kept("tally").quizBest ?? 0)) keep("tally", { ...kept("tally"), quizBest: this.row });
    } else this.row = 0;
    this.render();
  }

  private render(): void {
    const song = this.choices[this.right];
    if (!song) {
      this.el.innerHTML = `<p class="bt-hint">${t("You hear up to 15 seconds of a song and pick its title.")}</p><button class="btn btn-primary btn-sm" type="button" data-next>${icon("play")}${t("Start")}</button>`;
      return;
    }
    const over = this.picked !== null;
    this.el.innerHTML = `
      <div class="quiz-art${over && song.art ? "" : " hidden-art"}">${over && song.art ? `<img src="${song.art}" alt="" />` : icon("music")}</div>
      <div class="quiz-picks">${this.choices.map((s, i) => `<button type="button" data-pick="${i}" class="${over ? (i === this.right ? "right" : i === this.picked ? "wrong" : "") : ""}"${over ? " disabled" : ""}><b>${esc(s.title)}</b><span>${esc(s.artist)}</span></button>`).join("")}</div>
      <div class="quiz-foot"><span class="bt-hint num">${t("{n} in a row, best {best}", { n: num(this.row), best: num(kept("tally").quizBest ?? 0) })}</span><button class="btn btn-sm${over ? " btn-primary" : ""}" type="button" data-next>${over ? t("Next song") : t("Skip")}</button></div>`;
  }
}
