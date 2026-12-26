/* sound.ts: what the visualizer hears. Each frame it's told the song's frequencies and keeps how loud each
 * band is, how much bass, middle and treble there is, and when a drum was hit. */

/** Where frequencies come from: the browser's AnalyserNode, or a song that's read by hand (obs/spectrum). */
export interface FreqSource {
  readonly fftSize: number;
  readonly frequencyBinCount: number;
  getFloatFrequencyData(into: Float32Array): void;
  getFloatTimeDomainData(into: Float32Array): void;
}

/** Two of them, as one can't have both: `long` tells low notes apart, `short` is quick. */
export interface AnalyserSet {
  rate: number;
  long: FreqSource;
  short: FreqSource;
}

export interface Hearing {
  /** 0 to 1: how little is enough to fill a bar */
  sensitivity: number;
  /** 0 to 1, from smooth to fast */
  reaction: number;
}

export const BANDS = 128;
const LOWEST = 30;
const HIGHEST = 16_000;
const SILENT = -160;

/** Where a frequency is among the bands, 0 to 1. */
export const bandPos = (hz: number): number => Math.log(hz / LOWEST) / Math.log(HIGHEST / LOWEST);
const hertz = (place: number): number => LOWEST * (HIGHEST / LOWEST) ** place;

interface Band {
  from: number;
  to: number;
  /** music gets quieter by about 3 dB each octave up: this evens it out */
  lift: number;
  /** the short analyser can't tell bands this low apart */
  low: boolean;
  part: "bass" | "middle" | "treble";
  drum: "kick" | "snare" | null;
}
const bands = Array.from({ length: BANDS }, (_, i): Band => {
  const [from, middle, to] = [i, i + 0.5, i + 1].map((at) => hertz(at / BANDS));
  return {
    from,
    to,
    lift: 3 * Math.log2(middle / 1000),
    low: to < 400,
    part: middle < 160 ? "bass" : middle < 2000 ? "middle" : "treble",
    drum: middle > 40 && middle < 140 ? "kick" : middle > 1800 && middle < 9000 ? "snare" : null,
  };
});

/** How loud it is between two frequencies, in dB. `bins` are `width` Hz apart. */
export function loudness(bins: ArrayLike<number>, width: number, from: number, to: number): number {
  const at = (bin: number): number => Math.max(SILENT, bins[bin] ?? SILENT);
  const [first, last] = [from / width, to / width];
  if (last - first < 1.2) {
    const middle = (first + last) / 2;
    const bin = Math.floor(middle);
    return at(bin) + (at(bin + 1) - at(bin)) * (middle - bin);
  }
  let loudest = SILENT;
  for (let bin = Math.floor(first); bin <= Math.ceil(last); bin++) loudest = Math.max(loudest, at(bin));
  return loudest;
}

/** How far something gets in `dt` that needs about `time` seconds. */
export const approach = (dt: number, time: number): number => 1 - Math.exp(-dt / time);

/** How high each band stands, 0 to 1. A loud song and a quiet one look the same, as it goes by the loudest
 * band of late. A sound that just goes on fills half at most: the rest is for what stands out, or a dense
 * song would be a wall. */
export class Heights {
  readonly now = new Float32Array(BANDS);
  /** what each band usually has, in dB */
  private readonly usual = new Float32Array(BANDS);
  private loudest = -40;
  private fresh = true;

  /** `db` null: nothing to hear, so everything falls. */
  feed(db: Float32Array | null, dt: number, { sensitivity, reaction }: Hearing): void {
    const calm = 1 - reaction;
    const rise = approach(dt, 0.004 + 0.05 * calm);
    const fall = approach(dt, 0.07 + 0.38 * calm);
    const settle = approach(dt, 0.8);
    if (db) this.listen(Math.max(...db), dt);
    if (db && this.fresh) this.usual.set(db);
    this.fresh = !db;
    const range = 50 - 24 * sensitivity;
    const leap = 14 - 6 * sensitivity;
    for (let i = 0; i < BANDS; i++) {
      let goal = 0;
      if (db) {
        const level = Math.max(0, Math.min(1, 1 + (db[i] - this.loudest) / range));
        const above = Math.max(0, db[i] - this.usual[i]) / leap;
        goal = Math.min(1, level ** 1.6 / 2 + above * (0.3 + 0.45 * level));
        this.usual[i] += (db[i] - this.usual[i]) * settle;
      }
      this.now[i] += (goal - this.now[i]) * (goal > this.now[i] ? rise : fall);
    }
  }

  /** Louder at once, quieter by 5 dB a second. */
  private listen(peak: number, dt: number): void {
    const next = peak > this.loudest ? this.loudest + (peak - this.loudest) * Math.min(1, dt * 25) : this.loudest - dt * 5;
    this.loudest = Math.max(-75, next);
  }
}

/** Notices a hit: when it gets louder by clearly more than it usually does. */
export class Drum {
  private before = 0;
  private usual = 0;
  private spread = 0;
  private quiet = 0;

  /** `clearly`: how many times the usual ups and downs; `rest`: seconds until the next can be one. */
  constructor(
    private readonly clearly: number,
    private readonly rest: number,
  ) {}

  hit(energy: number, dt: number): boolean {
    const more = Math.max(0, energy - this.before);
    this.before = energy;
    this.quiet += dt;
    const hit = this.quiet > this.rest && more > 1e-4 && more > this.usual + this.clearly * Math.sqrt(this.spread);
    const share = approach(dt, 0.45);
    this.usual += (more - this.usual) * share;
    this.spread += ((more - this.usual) ** 2 - this.spread) * share;
    if (hit) this.quiet = 0;
    return hit;
  }

  forget(): void {
    this.before = this.usual = this.spread = this.quiet = 0;
  }
}

/** The same row with another number of values: the highest of those that become one, or steps in between. */
export function stretch(row: Float32Array, count: number): Float32Array {
  const each = row.length / count;
  return Float32Array.from({ length: count }, (_, i) => {
    if (each >= 1) return Math.max(...row.subarray(Math.floor(i * each), Math.ceil((i + 1) * each)));
    const at = Math.max(0, (i + 0.5) * each - 0.5);
    const left = Math.floor(at);
    const right = Math.min(row.length - 1, left + 1);
    return row[left] + (row[right] - row[left]) * (at - left);
  });
}

export class Sound {
  bass = 0;
  middle = 0;
  treble = 0;
  /** 1 on a kick, then fading */
  kick = 0;
  /** the drum that was hit this frame */
  drum: "kick" | "snare" | null = null;
  /** the wave itself, −1 to 1 */
  wave = new Float32Array(2048);
  private readonly heights = new Heights();
  private readonly db = new Float32Array(BANDS);
  private readonly drums = { kick: new Drum(1.6, 0.14), snare: new Drum(1.8, 0.12) };
  private readonly bins = { long: new Float32Array(0), short: new Float32Array(0) };
  private readonly rows = new Map<number, Float32Array>();

  /** Hears one frame; without `from` it's silent. */
  hear(from: AnalyserSet | null, dt: number, how: Hearing): void {
    this.rows.clear();
    this.kick *= Math.exp(-dt / 0.13);
    this.drum = null;
    if (from) this.read(from, dt);
    else this.wave.fill(0);
    this.heights.feed(from && this.db, dt, how);

    const sum = { bass: 0, middle: 0, treble: 0 };
    const count = { ...sum };
    bands.forEach(({ part }, i) => {
      sum[part] += this.heights.now[i];
      count[part]++;
    });
    this.bass = sum.bass / count.bass;
    this.middle = sum.middle / count.middle;
    this.treble = sum.treble / count.treble;
  }

  private read(from: AnalyserSet, dt: number): void {
    for (const which of ["long", "short"] as const) {
      if (this.bins[which].length !== from[which].frequencyBinCount) this.bins[which] = new Float32Array(from[which].frequencyBinCount);
      from[which].getFloatFrequencyData(this.bins[which]);
    }
    if (this.wave.length !== from.short.fftSize) this.wave = new Float32Array(from.short.fftSize);
    from.short.getFloatTimeDomainData(this.wave);

    const energy = { kick: 0, snare: 0 };
    bands.forEach((band, i) => {
      const which = band.low ? "long" : "short";
      const level = loudness(this.bins[which], from.rate / from[which].fftSize, band.from, band.to);
      this.db[i] = level + band.lift;
      if (band.drum) energy[band.drum] += 10 ** (this.db[i] / 20);
    });
    const snare = this.drums.snare.hit(energy.snare, dt);
    if (this.drums.kick.hit(energy.kick, dt)) {
      this.drum = "kick";
      this.kick = 1;
    } else if (snare) this.drum = "snare";
  }

  /** The bands as `count` bars from low to high, or with the low ones in the middle. */
  bars(count: number, mirrored = false): Float32Array {
    const wanted = mirrored ? Math.ceil(count / 2) : count;
    let row = this.rows.get(wanted);
    if (!row) this.rows.set(wanted, (row = stretch(this.heights.now, wanted)));
    if (!mirrored) return row;
    const middle = (count - 1) / 2;
    return Float32Array.from({ length: count }, (_, i) => row[Math.floor(Math.abs(i - middle))]);
  }

  /** Is there still something falling? */
  get moving(): boolean {
    return this.kick > 0.01 || this.heights.now.some((height) => height > 0.004);
  }

  /** Another song: what was usual isn't any more. */
  forget(): void {
    this.drums.kick.forget();
    this.drums.snare.forget();
  }
}
