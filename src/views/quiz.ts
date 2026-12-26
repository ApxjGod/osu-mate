/* quiz.ts — "Guess the song": a few seconds out of a song (one of osu!'s well-known ones, or the
 * library's), four titles to pick from. Its own sound, so the player keeps its place (it pauses meanwhile). */
import { asApiError, fileUrl, thumbUrl } from "../lib/api";
import { displayArtist, displayTitle, esc, num } from "../lib/format";
import { count, keep, kept } from "../lib/kept";
import { events as storeEvents, store } from "../lib/store";
import type { webMaps } from "../lib/web-maps";
import { PATIENCE, previewSources, previewVolume, stopPreview, tellMuted } from "../ui/preview";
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

/** A song's sound, loaded and at the part to hear; null when no source has it. */
async function ready(song: Song): Promise<HTMLAudioElement | null> {
  for (const src of song.sound) {
    const a = new Audio();
    a.preload = "auto";
    const ok = await new Promise<boolean>((done) => {
      const late = window.setTimeout(() => done(false), PATIENCE);
      const end = (v: boolean) => (clearTimeout(late), done(v));
      a.addEventListener("error", () => end(false), { once: true });
      a.addEventListener("loadedmetadata", () => {
        if (song.from === null) return;
        const from = song.from / 1000;
        a.currentTime = from > 0 && from < a.duration - 5 ? from : a.duration * 0.35;
      }, { once: true });
      // a jump into the song starts loading anew: "canplay" comes again after it
      a.addEventListener("canplay", () => !a.seeking && end(true));
      a.src = src;
    });
    if (ok) return a;
    a.removeAttribute("src");
    a.load();
  }
  return null;
}

/** Four songs, one of them ready to be heard. */
interface Question {
  choices: Song[];
  right: number;
  audio: HTMLAudioElement;
}

/** the quiz being heard: the player starting stops it */
let heard: Quiz | null = null;
player.bus.on("state", (playing) => playing && heard?.stop());
storeEvents.on("prefs", (p) => "volume" in p && heard?.follow());

export class Quiz {
  readonly el = document.createElement("div");
  private audio: HTMLAudioElement | null = null;
  private stopAt = 0;
  private choices: Song[] = [];
  private right = -1;
  private picked: number | null = null;
  private row = 0;
  /** the next question, loading while this one is answered */
  private ahead: Promise<Question | null> | null = null;
  private aheadOf = "";
  private job = 0;
  private waiting = false;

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

  follow(): void {
    if (this.audio) this.audio.volume = previewVolume();
  }

  stop(): void {
    this.job++;
    clearTimeout(this.stopAt);
    this.audio?.pause();
    this.audio = null;
    if (heard === this) heard = null;
    if (!this.waiting) return;
    this.waiting = false;
    this.render();
  }

  private next(): void {
    if (this.waiting) return;
    this.stop();
    const { source } = this.web();
    if (!this.songs()) return void toast(t("Loading osu!'s maps…"));
    const coming = (this.aheadOf === source && this.ahead) || this.prepare();
    this.ahead = null;
    const job = ++this.job;
    this.waiting = true;
    this.render();
    void coming.then((q) => {
      if (job !== this.job) return;
      this.waiting = false;
      if (q) this.ask(q);
      else {
        this.render();
        toast(t("No song could be loaded. Check your connection and try again."), { kind: "danger" });
      }
    });
  }

  private ask(q: Question): void {
    this.choices = q.choices;
    this.right = q.right;
    this.picked = null;
    stopPreview();
    if (player.playing) player.toggle();
    const a = (this.audio = q.audio);
    heard = this;
    a.volume = previewVolume();
    tellMuted();
    // the 15 seconds run from the first sound on
    a.addEventListener("playing", () => {
      if (this.audio !== a) return;
      clearTimeout(this.stopAt);
      this.stopAt = window.setTimeout(() => this.stop(), LISTEN);
    }, { once: true });
    a.play().catch((e) => {
      if (this.audio === a) toast(asApiError(e).message, { kind: "danger" });
    });
    this.render();
    this.aheadOf = this.web().source;
    this.ahead = this.prepare();
  }

  /** The next question with its song loaded; one that can't be loaded makes way for another. */
  private async prepare(): Promise<Question | null> {
    for (let tries = 0; tries < 4; tries++) {
      const take = this.deal();
      if (!take) return null;
      const right = take[0];
      const audio = await ready(right);
      if (!audio) continue;
      const choices = take.sort(() => Math.random() - 0.5);
      return { choices, right: choices.indexOf(right), audio };
    }
    return null;
  }

  private deal(): Song[] | null {
    const songs = this.songs();
    if (!songs) return null;
    const titles = new Set<string>();
    const take: Song[] = [];
    for (let n = 0; take.length < 4 && n < 400; n++) {
      const song = songs[Math.floor(Math.random() * songs.length)]?.();
      const title = song?.title.toLowerCase();
      if (!song || !title || titles.has(title)) continue;
      titles.add(title);
      take.push(song);
    }
    if (take.length === 4) return take;
    toast(t("The quiz needs at least four songs in your library."));
    return null;
  }

  /** What can be asked for; null while osu!'s maps are still coming. */
  private songs(): (() => Song)[] | null {
    const { source, rows } = this.web();
    if (source === "loading") return null;
    if (source === "web") {
      this.known = this.knownOf === rows ? this.known : [...rows].sort((a, b) => b.web.plays - a.web.plays).slice(0, KNOWN);
      this.knownOf = rows;
      return this.known.map(({ web: w }) => () => ({ title: w.title, artist: w.artist, art: `https://assets.ppy.sh/beatmaps/${w.set}/covers/card@2x.jpg`, sound: previewSources({ id: w.set }), from: null }));
    }
    const unicode = store.prefs.unicode;
    return (store.snap?.sets ?? []).filter((s) => s.audio && s.maps.length).map((s) => () => ({
      title: displayTitle(s, unicode), artist: displayArtist(s, unicode), art: s.bg ? thumbUrl(s.bg, 360) : undefined, sound: [fileUrl(s.audio!)], from: s.preview ?? 0,
    }));
  }
  private known: ReturnType<typeof webMaps>["rows"] = [];
  private knownOf: unknown = null;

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
    if (this.waiting) {
      this.el.innerHTML = `<div class="quiz-art">${icon("music")}</div><p class="bt-hint" role="status">${t("Getting the next song…")}</p>`;
      return;
    }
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
