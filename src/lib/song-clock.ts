/* song-clock.ts: a smooth clock for what's drawn to a song. An audio element tells its time in steps, on Linux
 * sometimes even a little backwards. This one runs on by itself and only leans towards what it's told. */

/** ms it may be off before it was somebody jumping: ahead, and behind */
const JUMP = { ahead: 100, behind: -300 };
/** the part of a difference that's made up for with each reading */
const LEAN = 0.1;

export class SongClock {
  /** how often the song went backwards while it played */
  backSteps = 0;
  private last: { ms: number; now: number; told: number } | null = null;

  /** Where the song is, in ms; `told` by the element at `now`. */
  read(told: number, now: number, rate: number, playing: boolean): number {
    const { last } = this;
    if (last && playing && told < last.told - 0.5) this.backSteps++;
    let ms = told;
    if (last && playing) {
      const expected = last.ms + (now - last.now) * rate;
      const off = told - expected;
      if (off <= JUMP.ahead && off >= JUMP.behind) ms = Math.max(last.ms, expected + off * LEAN);
    }
    this.last = { ms, now, told };
    return ms;
  }
}
