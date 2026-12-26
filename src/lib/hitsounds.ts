/* hitsounds.ts: what a chart sounds like when it's played: each note's sounds as it's hit, a slider's and a
 * spinner's for as long as they last. Which they are is worked out in src-tauri/src/hitsounds.rs, and they come
 * from the beatmap or the skin. They're higher and lower with the song's speed, as in osu!lazer. */
import { api, fileUrl } from "./api";
import { OnSong } from "./on-song";
import { heardAt, type Press } from "./retime";
import type { SoundChain } from "./skin/sounds";
import { firstFrom } from "./sorted";
import type { ChartSounds, HitSample, UiPrefs } from "./types";
import { wavFallback } from "./wav";

/** A sound to be heard once. */
interface Hit {
  time: number;
  sample: number;
  /** 0 to 1 */
  volume: number;
}

/** One that goes on and on until its time is up; its pitch can rise until some point. */
interface Loop extends Hit {
  end: number;
  pitch: { from: number; to: number; until: number };
}

/** sounds that are later than this aren't played at all, ms */
const TOO_LATE = 40;

async function read(context: AudioContext, url: string): Promise<AudioBuffer | null> {
  const answer = await fetch(url);
  if (!answer.ok) return null;
  const bytes = await answer.arrayBuffer();
  // what it decodes can't be used again, so it gets a copy
  const usual = await context.decodeAudioData(bytes.slice(0)).catch(() => null);
  if (usual) return usual;
  const wav = wavFallback(bytes);
  if (!wav) return null;
  if ("encoded" in wav) return context.decodeAudioData(wav.encoded);
  const [{ length }] = wav.channels;
  const buffer = new AudioBuffer({ numberOfChannels: wav.channels.length, length, sampleRate: wav.rate });
  wav.channels.forEach((channel, i) => buffer.copyToChannel(channel as Float32Array<ArrayBuffer>, i));
  return buffer;
}

/** osu!catch's bananas sound higher the more there were. */
function pitchOf(sample: HitSample): number {
  const banana = "skin" in sample && /^catch:banana:(\d+)$/.exec(sample.skin);
  return banana ? 0.77 + Number(banana[1]) * 0.006 : 1;
}

function* inGroups(list: readonly number[], size: number): Generator<number[]> {
  for (let i = 0; i < list.length; i += size) yield list.slice(i, i + size);
}
const hitsOf = ({ events }: ChartSounds): Hit[] => Array.from(inGroups(events, 3), ([time, sample, volume]) => ({ time, sample, volume: volume / 100 }));
const loopsOf = ({ loops = [] }: ChartSounds): Loop[] =>
  Array.from(inGroups(loops, 7), ([time, end, sample, volume, from, to, until]) => ({ time, end, sample, volume: volume / 100, pitch: { from, to, until } }));

interface Loaded {
  hits: Hit[];
  loops: Loop[];
  samples: readonly HitSample[];
  pitches: number[];
  /** null until it's there, and if it can't be */
  buffers: (AudioBuffer | null)[];
}

class Hitsounds extends OnSong {
  private wanted = "";
  private chart: { mapId: string; sounds: Promise<ChartSounds> } | null = null;
  private loaded: Loaded | null = null;
  /** decoded, by where they come from; only this chart's, as some have hundreds */
  private files = new Map<string, Promise<AudioBuffer | null>>();
  private presses: readonly Press[] | null = null;
  /** in the order they're heard: a replay moves them */
  private hits: Hit[] = [];
  private next = { hit: 0, loop: 0 };

  protected volume = ({ volume, hitsoundVolume }: UiPrefs): number => (volume * hitsoundVolume) ** 2;
  protected loudness = (changed: Partial<UiPrefs>): boolean => "volume" in changed || "hitsoundVolume" in changed;
  protected any = (): boolean => !!this.loaded;

  /** How many of the sounds are the beatmap's own; null if there's nothing yet. */
  get custom(): number | null {
    return this.loaded && this.loaded.samples.filter((sample) => "file" in sample).length;
  }

  async load(mapId: string, skin: SoundChain, skinId: string): Promise<void> {
    const wanted = `${mapId}|${skinId}`;
    if (wanted === this.wanted) return;
    this.clear();
    this.wanted = wanted;
    const context = this.audio();
    if (!context) return;
    if (this.chart?.mapId !== mapId) this.chart = { mapId, sounds: api.getHitsounds(mapId) };
    const sounds = await this.chart.sounds.catch((error: unknown) => {
      console.warn("[hitsounds]", error);
      return null;
    });
    if (wanted !== this.wanted) return;
    if (!sounds) {
      this.chart = null;
      return;
    }
    const { samples } = sounds;
    const loaded: Loaded = { hits: hitsOf(sounds), loops: loopsOf(sounds), samples, pitches: samples.map(pitchOf), buffers: samples.map(() => null) };
    this.loaded = loaded;
    this.arrange();
    const files = new Map<string, Promise<AudioBuffer | null>>();
    samples.forEach((sample, i) => {
      const url = "file" in sample ? fileUrl(sample.file) : skin.find(sample.skin);
      if (!url) return;
      const file = files.get(url) ?? this.files.get(url) ?? read(context, url).catch(() => null);
      files.set(url, file);
      // each is heard from when it's there
      void file.then((buffer) => (loaded.buffers[i] = buffer));
    });
    this.files = files;
  }

  clear(): void {
    this.wanted = "";
    this.loaded = null;
    this.hits = [];
    this.takeBack();
  }

  /** When a replay hit the notes; null if everything is hit when it should be. */
  setPlay(presses: readonly Press[] | null): void {
    this.presses = presses;
    this.arrange();
  }

  private arrange(): void {
    const hits = this.loaded?.hits ?? [];
    const heard = this.presses && heardAt(this.presses);
    this.hits = heard ? hits.flatMap((hit) => ((time) => (time === null ? [] : [{ ...hit, time }]))(heard(hit.time))).sort((a, b) => a.time - b.time) : hits;
    this.takeBack();
    this.go();
  }

  protected from(song: number): void {
    const { loops } = this.loaded!;
    this.next = { hit: firstFrom(this.hits.map(({ time }) => time), song - TOO_LATE), loop: firstFrom(loops.map(({ time }) => time), song) };
    // those that are on already go on from the middle
    for (const loop of loops.slice(0, this.next.loop)) if (loop.end > song) this.loop(loop, song);
  }

  protected upTo(song: number): void {
    const { loops } = this.loaded!;
    while (this.hits[this.next.hit]?.time <= song) this.hit(this.hits[this.next.hit++]);
    while (loops[this.next.loop]?.time <= song) this.loop(loops[this.next.loop++]);
  }

  private source(sample: number): AudioBufferSourceNode | null {
    const buffer = this.loaded!.buffers[sample];
    return buffer && new AudioBufferSourceNode(this.audio()!, { buffer });
  }

  private hit({ time, sample, volume }: Hit): void {
    const now = this.audio()!.currentTime;
    const at = this.heard(time);
    const source = volume > 0 && at > now - TOO_LATE / 1000 ? this.source(sample) : null;
    if (!source) return;
    source.playbackRate.value = this.rate * this.loaded!.pitches[sample];
    this.play(source, volume, Math.max(now, at));
  }

  /** `from`: where in the song it's taken up. */
  private loop({ time, end, sample, volume, pitch }: Loop, from = time): void {
    const now = this.audio()!.currentTime;
    const [at, over] = [Math.max(now, this.heard(from)), this.heard(end)];
    const source = volume > 0 && over > at ? this.source(sample) : null;
    if (!source) return;
    source.loop = true;
    const { playbackRate } = source;
    const rising = pitch.until > from;
    const risen = rising ? Math.max(0, (from - time) / (pitch.until - time)) : 1;
    playbackRate.setValueAtTime((pitch.from + (pitch.to - pitch.from) * risen) * this.rate, at);
    if (rising) playbackRate.linearRampToValueAtTime(pitch.to * this.rate, Math.max(at, this.heard(pitch.until)));
    this.play(source, volume, at, over);
  }
}

export const hitsounds = new Hitsounds();
