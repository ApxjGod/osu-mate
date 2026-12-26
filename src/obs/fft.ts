/* fft.ts: how loud each pitch of a song is at one moment, in the numbers a browser's AnalyserNode has: a Blackman
 * window, a Fourier transform, and decibels of each part's share. The pages for OBS have the song but don't play it.
 *
 * The samples are real numbers, so two of them go into each complex one: that halves the work, and at the end the
 * two are told apart again. */

const SILENCE = -200;

export class Fourier {
  private readonly half: number;
  private readonly window: Float32Array;
  /** where each complex number has to be before the first step */
  private readonly place: Uint32Array;
  /** once around the circle in `size` steps, half of it */
  private readonly cos: Float32Array;
  private readonly sin: Float32Array;
  private readonly re: Float32Array;
  private readonly im: Float32Array;

  /** `size` has to be a power of two. */
  constructor(readonly size: number) {
    const half = (this.half = size / 2);
    const turn = (2 * Math.PI) / size;
    this.window = Float32Array.from({ length: size }, (_, i) => 0.42 - 0.5 * Math.cos(turn * i) + 0.08 * Math.cos(2 * turn * i));
    this.cos = Float32Array.from({ length: half }, (_, i) => Math.cos(turn * i));
    this.sin = Float32Array.from({ length: half }, (_, i) => -Math.sin(turn * i));
    this.place = new Uint32Array(half);
    for (let i = 1; i < half; i++) this.place[i] = (this.place[i >> 1] >> 1) + (i % 2 ? half / 2 : 0);
    this.re = new Float32Array(half);
    this.im = new Float32Array(half);
  }

  /** Decibels into `out`, lowest pitch first, of the samples up to `end`. It's quiet before and after the song. */
  decibels(song: Float32Array, end: number, out: Float32Array): void {
    const { half, size, window, place, re, im } = this;
    const start = end - size;
    const sample = (i: number): number => (song[start + i] ?? 0) * window[i];
    for (let i = 0; i < half; i++) {
      re[place[i]] = sample(2 * i);
      im[place[i]] = sample(2 * i + 1);
    }
    for (let reach = 1; reach < half; reach *= 2) this.step(reach);
    for (let i = 0; i < Math.min(half, out.length); i++) {
      const loud = this.magnitude(i) / size;
      out[i] = loud > 1e-10 ? 20 * Math.log10(loud) : SILENCE;
    }
  }

  /** Joins neighbouring transforms of `reach` numbers into ones twice that long. */
  private step(reach: number): void {
    const { half, cos, sin, re, im } = this;
    for (let n = 0; n < reach; n++) {
      const angle = (n * half) / reach;
      const [c, s] = [cos[angle], sin[angle]];
      for (let low = n; low < half; low += 2 * reach) {
        const high = low + reach;
        const x = re[high] * c - im[high] * s;
        const y = re[high] * s + im[high] * c;
        re[high] = re[low] - x;
        im[high] = im[low] - y;
        re[low] += x;
        im[low] += y;
      }
    }
  }

  /** Of one pitch, from the transform of the even and that of the odd samples. */
  private magnitude(i: number): number {
    const { half, cos, sin, re, im } = this;
    const mirror = (half - i) % half;
    const [evenRe, evenIm] = [re[i] + re[mirror], im[i] - im[mirror]];
    const [oddRe, oddIm] = [im[i] + im[mirror], re[mirror] - re[i]];
    return Math.hypot(evenRe + oddRe * cos[i] - oddIm * sin[i], evenIm + oddRe * sin[i] + oddIm * cos[i]) / 2;
  }
}
