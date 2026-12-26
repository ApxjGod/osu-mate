/* on-song.ts: sounds that go along with the song that plays. Each is started a little early, set to the
 * moment it's due on the clock the song itself runs on (eq.ts), so it's exact however busy the app is. Once
 * the song stops or jumps, what was set is taken back, and it goes on from the new place. */
import { player } from "../player";
import { audioContext } from "./eq";
import { events, store } from "./store";
import type { UiPrefs } from "./types";

/** sounds are set this long before they're due, s */
const EARLY = 0.12;
/** and looked for this often, ms */
const EVERY = 25;
/** if the song is this far from where it should be, it was moved, ms */
const MOVED = 40;
/** smaller differences are taken in a bit at a time, as the song says where it is only in steps */
const TAKEN = 0.1;
const CHANGES = ["play", "pause", "seeking", "seeked", "ratechange"] as const;

export abstract class OnSong {
  private context: AudioContext | null = null;
  private out: GainNode | null = null;
  private listening: AbortController | null = null;
  private timer = 0;
  /** where the song was at some moment of the context's clock */
  private sync: { song: number; at: number; rate: number } | null = null;
  private readonly set = new Set<AudioScheduledSourceNode>();

  constructor() {
    events.on("prefs", (changed) => this.loudness(changed) && this.setVolume());
  }

  /** How loud all of it is. */
  protected abstract volume(prefs: UiPrefs): number;
  /** Whether a change of the settings changes that. */
  protected abstract loudness(changed: Partial<UiPrefs>): boolean;
  /** Whether there's anything to play. */
  protected abstract any(): boolean;
  /** The song goes on from here. */
  protected abstract from(song: number): void;
  /** Set all the sounds up to here that aren't set yet. */
  protected abstract upTo(song: number): void;

  setActive(on: boolean): void {
    if (on === !!this.listening) return;
    if (on) {
      const { signal } = (this.listening = new AbortController());
      for (const change of CHANGES) player.audio.addEventListener(change, () => this.go(), { signal });
      this.timer = window.setInterval(() => this.go(), EVERY);
      this.go();
    } else {
      this.listening?.abort();
      this.listening = null;
      clearInterval(this.timer);
      this.takeBack();
    }
  }

  /** Sets what's due next. */
  protected go(): void {
    const { audio, rate } = player;
    const context = this.audio();
    if (!this.listening || context?.state !== "running" || audio.paused || audio.seeking || !this.any()) return this.takeBack();
    const at = context.currentTime;
    const song = audio.currentTime * 1000;
    const off = this.sync?.rate === rate ? song - this.songAt(at) : Infinity;
    if (this.sync && Math.abs(off) <= MOVED) this.sync.song += off * TAKEN;
    else {
      this.takeBack();
      this.sync = { song, at, rate };
      this.from(song);
    }
    this.upTo(this.songAt(at + EARLY));
  }

  /** Takes back all that was set, to begin anew. */
  protected takeBack(): void {
    this.sync = null;
    for (const sound of this.set) sound.stop();
    this.set.clear();
  }

  /** The context, once there is one. */
  protected audio(): AudioContext | null {
    if (this.context) return this.context;
    this.context = audioContext();
    if (!this.context) return null;
    this.out = this.context.createGain();
    this.out.connect(this.context.destination);
    this.setVolume();
    return this.context;
  }

  private setVolume(): void {
    if (this.context) this.out?.gain.setTargetAtTime(this.volume(store.prefs), this.context.currentTime, 0.015);
  }

  private songAt(at: number): number {
    const { song, at: since, rate } = this.sync!;
    return song + (at - since) * 1000 * rate;
  }

  /** The song's speed. */
  protected get rate(): number {
    return this.sync!.rate;
  }

  /** When a place in the song is heard, on the context's clock. */
  protected heard(song: number): number {
    const { song: from, at, rate } = this.sync!;
    return at + (song - from) / 1000 / rate;
  }

  /** Plays a sound from one moment to another, or to its end. */
  protected play(sound: AudioScheduledSourceNode, volume: number, from: number, to?: number): GainNode {
    const gain = this.context!.createGain();
    gain.gain.value = volume;
    sound.connect(gain).connect(this.out!);
    sound.start(from);
    if (to !== undefined) sound.stop(to);
    this.set.add(sound);
    sound.onended = () => {
      this.set.delete(sound);
      gain.disconnect();
    };
    return gain;
  }
}
