/* player.ts: plays the songs of your beatmaps, all over the app. What shows it (views/player-bar.ts,
 * views/fullscreen) listens to its bus. Speed and mods are picked once and stay for whatever plays next. */
import { fileUrl, mediaFromMemory, mediaUrl } from "./lib/api";
import { t } from "./lib/i18n";
import { Loudness } from "./lib/loudness";
import type { Mod } from "./lib/mods";
import { Queue, type SavedQueue } from "./lib/queue";
import { leadingSilence } from "./lib/silence";
import { Emitter, events, setPrefs, store } from "./lib/store";
import type { RepeatMode } from "./lib/types";
import { toast } from "./ui/controls";

/** What plays, by its place in the snapshot. */
export interface NowPlaying {
  set: number;
  map: number;
  audio: string;
  bg?: string;
}

/** What played and where, to go back to it. */
export interface PlayerSession {
  now: NowPlaying;
  queue: SavedQueue;
  at: number;
  playing: boolean;
}

export const RATE_MIN = 0.5;
export const RATE_MAX = 2;
export const RATE_STEP = 0.05;

/** so far into a song, Previous begins it again instead, s */
const BEGUN = 3;
/** a song that's taken up in the middle comes in over this long, ms */
const SOFTLY = 450;
/** nothing waits longer than this to find out where a song's silence ends, ms */
const PATIENCE = 400;
const REPEATS: RepeatMode[] = ["off", "all", "one"];

const wait = (ms: number): Promise<number> => new Promise((done) => setTimeout(done, ms, 0));

class Player {
  readonly bus = new Emitter<{ track: NowPlaying | null; state: boolean; queue: null; rate: number; pitch: boolean; mods: readonly Mod[] }>();
  readonly audio = Object.assign(new Audio(), {
    preload: "auto",
    // without this, what the visualizer hears of it is only silence
    crossOrigin: "anonymous",
    preservesPitch: true,
  });
  now: NowPlaying | null = null;
  rate = 1;
  /** it gets higher with the speed, as in Nightcore */
  pitch = false;
  mods: readonly Mod[] = [];
  private silent = false;
  private readonly queue = new Queue();
  private readonly loudness = new Loudness(this.audio, () => (this.silent ? 0 : store.prefs.volume ** 2));
  /** starts the next song once this one has faded out */
  private leaving: (() => void) | null = null;
  /** the next song only gets ready */
  private paused = false;
  /** counts the songs, to know when something that took long is for one that's gone */
  private job = 0;
  /** where the song began, s: after its silence */
  private begins = 0;

  constructor() {
    const { audio, bus } = this;
    audio.addEventListener("play", () => bus.emit("state", true));
    audio.addEventListener("pause", () => bus.emit("state", false));
    audio.addEventListener("ended", () => {
      bus.emit("state", false);
      if (this.hasNext) this.next();
    });
    for (const moved of ["timeupdate", "seeked"]) audio.addEventListener(moved, () => this.nearEnd());
    audio.addEventListener("error", () => this.now && this.failed());
    events.on("prefs", (changed) => {
      if ("repeat" in changed) audio.loop = changed.repeat === "one";
      if ("shuffle" in changed || "repeat" in changed) bus.emit("queue", null);
    });
  }

  get playing(): boolean {
    return !this.audio.paused && !this.audio.ended;
  }

  isCurrent(set: number): boolean {
    return this.now?.set === set;
  }

  private failed(): void {
    toast(t("The song doesn't play, there's something wrong with its file."), { kind: "danger" });
    this.stop();
  }

  // ── what plays ─────────────────────────────────────────────────────────────

  /** A set's song, or that of one of its difficulties. */
  private song(set: number, map = store.snap?.sets[set]?.maps[0]): NowPlaying | null {
    const { snap } = store;
    if (!snap?.sets[set] || map === undefined) return null;
    const audio = snap.maps[map]?.audio ?? snap.sets[set].audio;
    return audio ? { set, map, audio, bg: snap.maps[map]?.bg ?? snap.sets[set].bg } : null;
  }

  /** Plays a set's song, or pauses it if it's playing. `queue`: the list it was picked from; `at`: from there, s. */
  playSet(set: number, map?: number, queue?: number[], { at }: { at?: number } = {}): void {
    const song = this.song(set, map);
    if (!song) {
      if (store.snap) toast(t("This set has no audio file."));
      return;
    }
    this.queue.start(set, queue);
    if (this.leaving || this.now?.set !== set || this.now.audio !== song.audio) return this.change(song, at);
    this.bus.emit("queue", null);
    if (at === undefined) return this.toggle();
    this.audio.currentTime = Math.max(0, at);
    if (!this.playing) this.sound(SOFTLY);
  }

  /** Another difficulty of the set; its song goes on if it's the same. */
  selectMap(map: number): void {
    const { now } = this;
    if (!now || store.snap?.maps[map]?.set !== now.set) return;
    const song = this.song(now.set, map);
    if (song?.audio !== now.audio) return this.playSet(now.set, map);
    this.now = song;
    this.bus.emit("track", song);
  }

  /** Once the song that plays has faded out, the next one. */
  private change(song: NowPlaying, at?: number): void {
    // looked for already while the old one fades
    const silence = at === undefined && store.prefs.skipSilence ? leadingSilence(fileUrl(song.audio)) : Promise.resolve(0);
    const fade = this.now ? store.prefs.fadeIn * 1000 : 0;
    const impatient = !!this.leaving;
    this.job++;
    this.paused = false;
    this.leaving = () => {
      this.leaving = null;
      void this.begin(song, at, silence, fade);
    };
    if (impatient || !this.playing || !store.prefs.fadeOut) this.leaving();
    else this.loudness.fadeOut(store.prefs.fadeOut * 1000, () => this.leaving?.());
  }

  private async begin(song: NowPlaying, at: number | undefined, silence: Promise<number>, fade: number): Promise<void> {
    const { audio, job } = this;
    const late = (): boolean => job !== this.job;
    this.now = song;
    this.bus.emit("track", song);
    this.bus.emit("queue", null);
    audio.pause();
    audio.loop = store.prefs.repeat === "one";

    const url = mediaUrl(song.audio) ?? (mediaFromMemory ? null : fileUrl(song.audio));
    if (url) this.use(url);
    else {
      const file = await fetch(fileUrl(song.audio))
        .then((answer) => (answer.ok ? answer.blob() : null))
        .catch(() => null);
      if (late()) return;
      if (!file) return this.failed();
      this.use(URL.createObjectURL(file));
    }
    await new Promise((known) => audio.addEventListener("loadedmetadata", known, { once: true }));
    if (late()) return;
    const from = at ?? (await Promise.race([silence, wait(PATIENCE)]));
    if (late()) return;
    this.begins = Math.max(0, Number.isFinite(audio.duration) ? Math.min(from, audio.duration - 1) : from);
    audio.currentTime = this.begins;
    audio.playbackRate = this.rate;
    if (this.paused) {
      this.paused = false;
      this.loudness.fadeIn(0);
    } else this.sound(at === undefined ? fade : Math.max(fade, SOFTLY));
  }

  private use(url: string | null): void {
    const { audio } = this;
    if (audio.src.startsWith("blob:")) URL.revokeObjectURL(audio.src);
    if (url) audio.src = url;
    else audio.removeAttribute("src");
    audio.load();
  }

  // ── the queue ──────────────────────────────────────────────────────────────

  /** The set that comes next; null if none does. */
  get upNext(): number | null {
    return this.now && this.queue.next(store.prefs);
  }
  get hasNext(): boolean {
    return this.upNext !== null;
  }

  next(): void {
    for (let set = this.upNext; set !== null; set = this.upNext) {
      if (set === this.now?.set) return this.restart();
      const song = this.song(set);
      if (song) {
        this.queue.go(set);
        return this.change(song);
      }
      this.queue.drop(set);
    }
  }

  prev(): void {
    if (!this.now) return;
    const back = this.audio.currentTime - this.begins > BEGUN ? null : this.queue.back(store.prefs.shuffle);
    const song = back === null ? null : this.song(back);
    if (song) this.change(song);
    else this.restart();
  }

  restart(): void {
    if (!this.now) return;
    this.audio.currentTime = this.begins;
    if (!this.playing) this.sound(this.begins ? 0 : SOFTLY);
  }

  toggleShuffle(): void {
    setPrefs({ shuffle: !store.prefs.shuffle });
  }

  cycleRepeat(): void {
    setPrefs({ repeat: REPEATS[(REPEATS.indexOf(store.prefs.repeat) + 1) % REPEATS.length] });
  }

  // ── playing it ─────────────────────────────────────────────────────────────

  private sound(fade: number): void {
    this.loudness.fadeIn(fade);
    this.audio.play().catch((error: unknown) => console.warn("[player]", error));
  }

  toggle(): void {
    const { audio, leaving } = this;
    if (!this.now) return;
    if (leaving) {
      // paused as one was going: the next one is there, but waits
      this.loudness.stop();
      this.paused = true;
      leaving();
    } else if (this.playing) audio.pause();
    else {
      if (audio.ended) audio.currentTime = this.begins;
      this.sound(audio.currentTime < 0.05 ? 0 : SOFTLY);
    }
  }

  /** Pauses it, also a song that's only on its way. */
  pause(): void {
    if (this.leaving) return this.toggle();
    this.paused = true;
    this.audio.pause();
  }

  stop(): void {
    this.job++;
    this.leaving = null;
    this.paused = false;
    this.loudness.stop();
    this.audio.pause();
    this.use(null);
    this.now = null;
    this.queue.clear();
    this.bus.emit("track", null);
    this.bus.emit("state", false);
    this.bus.emit("queue", null);
  }

  /** The last seconds of a song fade out, if that's wanted. */
  private nearEnd(): void {
    const { audio, loudness } = this;
    const fade = store.prefs.fadeOut * 1000;
    if (!fade || audio.loop || this.leaving || !Number.isFinite(audio.duration)) return;
    const left = ((audio.duration - audio.currentTime) / (audio.playbackRate || 1)) * 1000;
    if (!loudness.fadesOut && this.playing && left > 0 && left <= fade) loudness.fadeOut(left);
    // someone went back
    else if (loudness.fadesOut && left > fade + 250) loudness.fadeIn(SOFTLY);
  }

  /** To a place in the song, 0 to 1. */
  seek(part: number): void {
    const { audio } = this;
    if (Number.isFinite(audio.duration)) audio.currentTime = Math.min(1, Math.max(0, part)) * audio.duration;
  }

  /** What plays now, before something else needs the player. */
  session(): PlayerSession | null {
    return this.now && { now: this.now, queue: this.queue.save(), at: this.audio.currentTime, playing: this.playing };
  }

  /** Goes back to what played; if it was paused, it still is. */
  resume(session: PlayerSession | null): void {
    this.audio.pause();
    const song = session && this.song(session.now.set, session.now.map);
    if (!song) return this.stop();
    this.queue.restore(session.queue);
    this.change(song, session.at);
    this.paused = !session.playing;
  }

  // ── how it sounds ──────────────────────────────────────────────────────────

  setVolume(volume: number): void {
    setPrefs({ volume: Math.min(1, Math.max(0, volume)) });
    this.loudness.changed();
  }

  /** Plays on without being heard, but the visualizer still hears it. */
  setSilent(on: boolean): void {
    if (on === this.silent) return;
    this.silent = on;
    this.loudness.changed();
  }

  /** The volume is this one's from now on (lib/eq.ts). */
  useGain(gain: GainNode): void {
    this.loudness.useGain(gain);
  }

  setRate(rate: number): void {
    const steps = Math.round(Math.min(RATE_MAX, Math.max(RATE_MIN, rate)) / RATE_STEP);
    const next = Math.round(steps * RATE_STEP * 100) / 100;
    if (next === this.rate) return;
    this.rate = next;
    this.audio.defaultPlaybackRate = this.audio.playbackRate = next;
    this.bus.emit("rate", next);
  }

  setPitch(on: boolean): void {
    if (this.pitch === on) return;
    this.audio.preservesPitch = !(this.pitch = on);
    this.bus.emit("pitch", on);
    // the speed has another name with it
    this.bus.emit("rate", this.rate);
  }

  setMods(mods: readonly Mod[]): void {
    if (mods.join() === this.mods.join()) return;
    this.mods = mods;
    this.bus.emit("mods", mods);
  }
}

export const player = new Player();
