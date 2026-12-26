/* metronome.ts: a tick on every beat of the song, a higher one where a bar begins. Its pitch stays the same at
 * any speed. */
import { type Beat, nextBeat } from "./beats";
import { OnSong } from "./on-song";
import type { UiPrefs } from "./types";

/** how long a tick is, s */
const TICK = 0.07;

class Metronome extends OnSong {
  private points: readonly number[] = [];
  private next: Beat | null = null;

  /** A chart's timing points (beats.ts). */
  setBeats(points: readonly number[]): void {
    this.points = points;
    this.takeBack();
  }

  protected volume = ({ volume }: UiPrefs): number => volume ** 2 / 2;
  protected loudness = (changed: Partial<UiPrefs>): boolean => "volume" in changed;
  protected any = (): boolean => this.points.length > 0;

  protected from(song: number): void {
    this.next = nextBeat(this.points, song);
  }

  protected upTo(song: number): void {
    while (this.next && this.next.time <= song) {
      this.tick(this.next);
      this.next = nextBeat(this.points, this.next.time + 1);
    }
  }

  private tick({ time, first }: Beat): void {
    const context = this.audio()!;
    const at = Math.max(context.currentTime, this.heard(time));
    const tone = new OscillatorNode(context, { frequency: first ? 1720 : 1180 });
    const { gain } = this.play(tone, 0, at, at + TICK);
    gain.setValueAtTime(0, at);
    gain.linearRampToValueAtTime(first ? 1 : 0.7, at + 0.002);
    gain.exponentialRampToValueAtTime(0.001, at + TICK - 0.01);
  }
}

export const metronome = new Metronome();
