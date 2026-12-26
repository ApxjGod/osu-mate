/* song.ts: the preview's songs and covers, made up on the spot from a number. */
import { chance } from "./chance";

const RATE = 22_050;
/** the chords go round, in half tones above the key */
const CHORDS = [[0, 7, 12, 15], [-4, 3, 8, 12], [-9, 3, 7, 10], [-2, 5, 10, 14]];

const pitch = (key: number, halves: number): number => 110 * 2 ** ((key + halves) / 12);

/** A song as a WAV file: a drum on each beat, a bass, and a tune going up and down the chord. */
export function song(seed: number, bpm: number, seconds: number): Buffer {
  const random = chance(seed);
  const key = random.between(0, 11);
  const order = Array.from({ length: 16 }, () => random.between(0, 3));
  const beat = 60 / bpm;
  const out = Buffer.alloc(44 + seconds * RATE * 2);
  out.write("RIFF", 0);
  out.writeUInt32LE(out.length - 8, 4);
  out.write("WAVEfmt ", 8);
  for (const [at, value, bytes] of [[16, 16, 4], [20, 1, 2], [22, 1, 2], [24, RATE, 4], [28, RATE * 2, 4], [32, 2, 2], [34, 16, 2], [40, out.length - 44, 4]]) out.writeUIntLE(value, at, bytes);
  out.write("data", 36);
  for (let i = 0; i < seconds * RATE; i++) {
    const t = i / RATE;
    const step = Math.floor((t / beat) * 4);
    const inBeat = t % beat;
    const inStep = t % (beat / 4);
    const chord = CHORDS[Math.floor(step / 16) % CHORDS.length];
    const loud = Math.floor(step / 64) % 4 === 2 ? 1 : 0.7;
    const drum = Math.sin(2 * Math.PI * (50 * inBeat + 7 * (1 - Math.exp(-28 * inBeat)))) * Math.exp(-9 * inBeat);
    const hat = step % 4 === 2 ? (Math.sin(i * 12.9898) * 43758.5453) % 1 * Math.exp(-60 * inStep) : 0;
    const bass = Math.sign(Math.sin(2 * Math.PI * pitch(key, chord[0]) * t)) * (1 - Math.exp(-6 * inBeat));
    const tune = Math.sin(2 * Math.PI * pitch(key, chord[order[step % 16]] + 24) * t) * Math.exp(-8 * inStep);
    const fade = Math.min(1, (seconds - t) / 2);
    out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, (drum * 0.5 + hat * 0.12 + bass * 0.08 + tune * 0.22 * loud) * fade)) * 32_000), 44 + i * 2);
  }
  return out;
}

/** One short click, for the hit sounds. */
export function click(high: boolean): Buffer {
  const out = song(0, 60, 0.12);
  for (let i = 0; i < out.length / 2 - 22; i++) out.writeInt16LE(Math.round(12_000 * Math.exp(-i / 260) * Math.sin(i * (high ? 0.9 : 0.35))), 44 + i * 2);
  return out;
}

/** A cover: hills under a sun, in two colours. */
export function cover(seed: number): string {
  const random = chance(seed * 7);
  const hue = random.between(0, 359);
  const other = (hue + random.between(30, 150)) % 360;
  const hill = (y: number): string => {
    const points = Array.from({ length: 9 }, (_, i) => `${i * 80},${y + random.between(-55, 55)}`);
    return `M0,360 L${points.join(" L")} L640,360 Z`;
  };
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
<defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="hsl(${hue} 70% 58%)"/><stop offset="1" stop-color="hsl(${other} 65% 28%)"/></linearGradient></defs>
<rect width="640" height="360" fill="url(#g)"/>
<circle cx="${random.between(120, 520)}" cy="${random.between(70, 150)}" r="${random.between(35, 80)}" fill="hsl(${other} 90% 82%)" opacity=".85"/>
${[190, 240, 295].map((y, i) => `<path d="${hill(y)}" fill="hsl(${other} 45% ${32 - i * 9}%)" opacity=".85"/>`).join("\n")}
</svg>`;
}
