/* wav.ts: .wav files a browser gives up on but osu! plays. Some have an Ogg or MP3 inside, which only has to be
 * taken out. Others are ADPCM, four bits a sample from the nineties: that's decoded here, in the kinds of
 * Microsoft (2) and IMA (17), the way everyone else does it. */

export type WavFallback = { encoded: ArrayBuffer } | { channels: Float32Array[]; rate: number };

interface Format {
  kind: number;
  channels: number;
  rate: number;
  /** bytes that belong together */
  block: number;
  /** what else it says about itself */
  more: DataView;
}
const MP3 = 0x55;
/** the real kind is further on */
const ELSEWHERE = 0xfffe;

const text = (bytes: Uint8Array, at: number, length = 4): string => String.fromCharCode(...bytes.subarray(at, at + length));

/** What's in the file: how it's written, and the sound. */
function open(file: ArrayBuffer): { format: Format; sound: Uint8Array } | null {
  const bytes = new Uint8Array(file);
  const view = new DataView(file);
  if (text(bytes, 0) !== "RIFF" || text(bytes, 8) !== "WAVE") return null;
  let format: Format | null = null;
  let next = 0;
  for (let at = 12; at + 8 <= bytes.length; at = next) {
    const size = view.getUint32(at + 4, true);
    const from = at + 8;
    // it can say it's longer than it is
    const to = Math.min(bytes.length, from + size);
    next = from + size + (size % 2);
    const name = text(bytes, at);
    if (name === "data") return format && { format, sound: bytes.subarray(from, to) };
    if (name !== "fmt " || to - from < 16) continue;
    const word = (offset: number): number => view.getUint16(from + offset, true);
    const kind = word(0) === ELSEWHERE && to - from >= 26 ? word(24) : word(0);
    format = { kind, channels: word(2), rate: view.getUint32(from + 4, true), block: word(12), more: new DataView(file, from + 16, to - from - 16) };
  }
  return null;
}

/** Collects samples (−32768 to 32767) for each channel. */
class Tape {
  readonly channels: Float32Array[];
  private readonly ends: number[];

  constructor(channels: number, room: number) {
    this.channels = Array.from({ length: channels }, () => new Float32Array(room));
    this.ends = new Array<number>(channels).fill(0);
  }
  add(channel: number, sample: number): void {
    this.channels[channel][this.ends[channel]++] = sample / 32_768;
  }
  /** All of them, as long as the shortest. */
  cut(): Float32Array[] {
    const length = Math.min(...this.ends);
    return this.channels.map((samples) => samples.subarray(0, length));
  }
}
const within = (sample: number): number => Math.max(-32_768, Math.min(32_767, sample));

/** Something that turns four bits into the next sample. */
type Voice = (bits: number) => number;
interface Kind {
  /** bytes at the start of each block, for each channel */
  head: number;
  /** Reads those: samples that come first, and what decodes the rest. */
  begin(block: DataView, channel: number, format: Format): { first: number[]; voice: Voice };
  /** Which channel the half byte number `i` after them is for, and whether it's the upper half. */
  order(i: number, channels: number): { channel: number; upper: boolean; byte: number };
}

const MS_PACE = [230, 230, 230, 230, 307, 409, 512, 614, 768, 614, 512, 409, 307, 230, 230, 230];
const MS_GUESSES = [256, 0, 512, -256, 0, 0, 192, 64, 240, 0, 460, -208, 392, -232];

const microsoft: Kind = {
  head: 7,
  begin(block, channel, { channels, more }) {
    const own = more.byteLength >= 6 ? more.getUint16(4, true) : 0;
    const guess = (which: number, part: number): number =>
      own && more.byteLength >= 6 + own * 4 ? more.getInt16(6 + (which < own ? which : 0) * 4 + part * 2, true) : (MS_GUESSES[which * 2 + part] ?? MS_GUESSES[part]);
    const which = block.getUint8(channel);
    const value = (row: number): number => block.getInt16(channels * (1 + row * 2) + channel * 2, true);
    let [step, last, before] = [value(0), value(1), value(2)];
    const [near, far] = [guess(which, 0), guess(which, 1)];
    return {
      first: [before, last],
      voice: (bits) => {
        const next = within(Math.trunc((last * near + before * far) / 256) + (bits > 7 ? bits - 16 : bits) * step);
        [before, last] = [last, next];
        step = Math.max(16, (step * MS_PACE[bits]) >> 8);
        return next;
      },
    };
  },
  order: (i, channels) => ({ channel: i % channels, upper: i % 2 === 0, byte: i >> 1 }),
};

/** each a tenth larger than the one before, as the standard has them */
const IMA_STEPS = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963,
  1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];

const ima: Kind = {
  head: 4,
  begin(block, channel) {
    let last = block.getInt16(channel * 4, true);
    let place = Math.min(88, block.getUint8(channel * 4 + 2));
    return {
      first: [last],
      voice: (bits) => {
        const step = IMA_STEPS[place];
        const size = bits & 7;
        // step × (size + ½) / 4, each part rounded down by itself
        const change = (step >> 3) + (size & 1 ? step >> 2 : 0) + (size & 2 ? step >> 1 : 0) + (size & 4 ? step : 0);
        last = within(bits & 8 ? last - change : last + change);
        place = Math.max(0, Math.min(88, place + (size < 4 ? -1 : (size - 3) * 2)));
        return last;
      },
    };
  },
  // four bytes for one channel, then four for the next
  order: (i, channels) => ({ channel: (i >> 3) % channels, upper: i % 2 === 1, byte: i >> 1 }),
};

function decode(kind: Kind, format: Format, sound: Uint8Array): Float32Array[] | null {
  const { channels, block } = format;
  const head = kind.head * channels;
  if (block <= head) return null;
  const tape = new Tape(channels, Math.ceil(sound.length / block) * ((block - head) * 2 + 2));
  for (let from = 0; from + head <= sound.length; from += block) {
    const part = new DataView(sound.buffer, sound.byteOffset + from, Math.min(block, sound.length - from));
    const voices = Array.from({ length: channels }, (_, channel) => {
      const { first, voice } = kind.begin(part, channel, format);
      for (const sample of first) tape.add(channel, sample);
      return voice;
    });
    // only whole rounds, so all channels stay together
    const round = kind === ima ? 4 * channels : 1;
    const halves = Math.floor((part.byteLength - head) / round) * round * 2;
    for (let i = 0; i < halves; i++) {
      const { channel, upper, byte } = kind.order(i, channels);
      const both = part.getUint8(head + byte);
      tape.add(channel, voices[channel](upper ? both >> 4 : both & 15));
    }
  }
  return tape.cut();
}

/** Another way to play a .wav the browser can't; null if there's none. */
export function wavFallback(file: ArrayBuffer): WavFallback | null {
  const found = file.byteLength > 12 ? open(file) : null;
  if (!found) return null;
  const { format, sound } = found;
  const mpeg = sound[0] === 0xff && sound[1] >= 0xe0;
  if (text(sound, 0) === "OggS" || text(sound, 0, 3) === "ID3" || mpeg || format.kind === MP3) return { encoded: sound.slice().buffer };

  const kind = format.kind === 2 && format.channels <= 2 ? microsoft : format.kind === 17 ? ima : null;
  if (!kind || !format.channels || format.channels > 8 || format.rate < 1000) return null;
  const channels = decode(kind, format, sound);
  return channels?.[0].length ? { channels, rate: format.rate } : null;
}
