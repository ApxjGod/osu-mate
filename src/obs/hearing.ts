/* hearing.ts: what the visualizer hears in OBS. Nothing plays there, so the song is loaded once, turned into
 * samples, and looked at where osu! is in it, as the two analysers in the app would (lib/vis/sound.ts). */
import type { AnalyserSet, FreqSource } from "../lib/vis/sound";
import { Fourier } from "./fft";

const RATE = 44_100;

class Hearing {
  samples = new Float32Array();
  /** the sample one's at */
  at = 0;

  through(size: number): FreqSource {
    const fourier = new Fourier(size);
    return {
      fftSize: size,
      frequencyBinCount: size / 2,
      getFloatFrequencyData: (into) => fourier.decibels(this.samples, this.at, into),
      getFloatTimeDomainData: (into) => {
        const start = this.at - into.length;
        for (let i = 0; i < into.length; i++) into[i] = this.samples[start + i] ?? 0;
      },
    };
  }
}

export class SongInOsu {
  private url: string | null = null;
  private ready = false;
  private readonly hearing = new Hearing();
  private readonly analysers: AnalyserSet = { rate: RATE, long: this.hearing.through(4096), short: this.hearing.through(2048) };

  /** Another song, or none. */
  async load(url: string | null): Promise<void> {
    if (url === this.url) return;
    this.url = url;
    this.ready = false;
    if (!url) return;
    const samples = await samplesOf(url).catch((error) => console.warn("The song can't be heard:", error));
    if (!samples || this.url !== url) return;
    this.hearing.samples = samples;
    this.ready = true;
  }

  /** At so many seconds; null as long as it isn't there. */
  at(seconds: number): AnalyserSet | null {
    this.hearing.at = Math.round(seconds * RATE);
    return this.ready ? this.analysers : null;
  }
}

/** Both sides of it mixed into one. */
async function samplesOf(url: string): Promise<Float32Array<ArrayBuffer>> {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${answer.status} for ${url}`);
  const song = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await answer.arrayBuffer());
  const mixed = new Float32Array(song.length);
  const share = 1 / song.numberOfChannels;
  for (let channel = 0; channel < song.numberOfChannels; channel++) song.getChannelData(channel).forEach((value, i) => (mixed[i] += value * share));
  return mixed;
}
