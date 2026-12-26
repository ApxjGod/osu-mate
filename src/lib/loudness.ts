/* loudness.ts: how loud the song is, and getting there bit by bit. Once it goes through Web Audio, that does
 * it; otherwise a timer. Both go on when the window is hidden, while frames don't. */

/** between two steps on the timer, ms */
const STEP = 16;

export class Loudness {
  private gain: GainNode | null = null;
  private timer = 0;
  private done: (() => void) | null = null;
  /** it's fading out, or has */
  private out = false;

  constructor(
    private readonly audio: HTMLAudioElement,
    /** 0 to 1, as it should be while the song plays */
    private readonly full: () => number,
  ) {}

  get fadesOut(): boolean {
    return this.out;
  }

  /** From now on this has the volume, and the song gets to it at full level. */
  useGain(gain: GainNode): void {
    this.gain = gain;
    this.audio.volume = 1;
    this.finish();
  }

  /** The volume was changed. A song on its way out isn't brought back by that. */
  changed(): void {
    if (this.out) return;
    this.stop();
    this.set(this.full());
  }

  fadeIn(ms: number): void {
    this.out = false;
    if (ms > 0) this.set(0);
    this.fade(this.full(), ms);
  }

  fadeOut(ms: number, done?: () => void): void {
    this.out = true;
    this.fade(0, ms, done);
  }

  /** Leaves off where it is. */
  stop(): void {
    clearInterval(this.timer);
    this.timer = 0;
    this.done = null;
  }

  /** What was on its way is there at once. */
  private finish(): void {
    const { done } = this;
    this.stop();
    this.set(this.out ? 0 : this.full());
    done?.();
  }

  private set(volume: number): void {
    if (!this.gain) {
      this.audio.volume = volume;
      return;
    }
    this.gain.gain.cancelScheduledValues(this.gain.context.currentTime);
    this.gain.gain.value = volume;
  }

  private fade(to: number, ms: number, done?: () => void): void {
    this.stop();
    this.done = done ?? null;
    const context = this.gain?.context as AudioContext | undefined;
    if (context?.state === "suspended") void context.resume();
    if (ms <= 0 || (context && context.state !== "running")) return this.finish();
    if (this.gain && context) {
      const { gain } = this.gain;
      gain.cancelScheduledValues(context.currentTime);
      gain.setValueAtTime(gain.value, context.currentTime);
      gain.linearRampToValueAtTime(to, context.currentTime + ms / 1000);
      this.timer = window.setTimeout(() => this.finish(), ms);
      return;
    }
    const from = this.audio.volume;
    const since = performance.now();
    this.timer = window.setInterval(() => {
      const part = (performance.now() - since) / ms;
      if (part >= 1) this.finish();
      else this.set(from + (to - from) * part);
    }, STEP);
  }
}
