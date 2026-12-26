import { describe, expect, it } from "vitest";
import { type AnalyserSet, bandPos, BANDS, Drum, Heights, loudness, Sound, stretch } from "./sound";

const FRAME = 1 / 60;
const row = (db: number): Float32Array => new Float32Array(BANDS).fill(db);
const feed = (heights: Heights, db: Float32Array | null, frames: number, reaction = 1): void => {
  for (let i = 0; i < frames; i++) heights.feed(db, FRAME, { sensitivity: 0.5, reaction });
};

describe("how high the bands stand", () => {
  it("is the same for a loud song and a quiet one", () => {
    const [loud, quiet] = [new Heights(), new Heights()];
    feed(loud, row(-10), 120);
    feed(quiet, row(-50), 120);
    expect(loud.now[9]).toBeCloseTo(quiet.now[9], 2);
    expect(loud.now[9]).toBeGreaterThan(0.3);
  });

  it("leaves room for what stands out", () => {
    const heights = new Heights();
    feed(heights, row(-20), 120);
    const before = heights.now[9];
    expect(before).toBeLessThan(0.6);
    const hit = row(-20);
    hit[9] = -8;
    feed(heights, hit, 3);
    expect(heights.now[9]).toBeGreaterThan(before + 0.3);
    expect(heights.now[30]).toBeLessThanOrEqual(before);
  });

  it("falls quickly or slowly, as one likes", () => {
    const [fast, smooth] = [new Heights(), new Heights()];
    for (const [heights, reaction] of [[fast, 1], [smooth, 0]] as const) {
      feed(heights, row(-20), 40, reaction);
      feed(heights, null, 6, reaction);
    }
    expect(fast.now[0]).toBeLessThan(smooth.now[0]);
  });
});

describe("drums", () => {
  it("are noticed when it suddenly gets louder, not when it's just loud", () => {
    const drum = new Drum(1.6, 0.1);
    const hits = (energy: (i: number) => number): number => Array.from({ length: 120 }, (_, i) => drum.hit(energy(i), FRAME)).filter(Boolean).length;
    expect(hits(() => 1)).toBeLessThanOrEqual(1);
    expect(hits((i) => (i % 30 ? 1 : 5))).toBe(4);
  });
});

describe("bands", () => {
  it("go from 30 Hz to 16 kHz", () => {
    expect([30, 16_000].map(bandPos)).toEqual([0, 1]);
  });

  it("take the loudest bin, or what's between two when they're narrow", () => {
    expect(loudness([-60, -40, -20, -80], 10, 5, 30)).toBe(-20);
    expect(loudness([-60, -40, -20], 10, 14, 16)).toBeCloseTo(-30);
  });

  it("can be fewer or more", () => {
    expect([...stretch(Float32Array.of(0.25, 0.75, 0.125, 0.5), 2)]).toEqual([0.75, 0.5]);
    expect([...stretch(Float32Array.of(0, 1), 4)]).toEqual([0, 0.25, 0.75, 1]);
  });
});

describe("a whole sound", () => {
  /** a tone at `hz` */
  const tone = (hz: number): AnalyserSet => {
    const source = (fftSize: number) => ({
      fftSize,
      frequencyBinCount: fftSize / 2,
      getFloatFrequencyData: (into: Float32Array) => into.fill(-Infinity).fill(-20, Math.floor((hz * fftSize) / 48_000), Math.ceil((hz * fftSize) / 48_000) + 1),
      getFloatTimeDomainData: (into: Float32Array) => into.fill(0.5),
    });
    return { rate: 48_000, long: source(4096), short: source(2048) };
  };

  it("has its tones where they belong", () => {
    const sound = new Sound();
    for (let i = 0; i < 30; i++) sound.hear(tone(80), FRAME, { sensitivity: 0.5, reaction: 1 });
    expect(sound.bass).toBeGreaterThan(sound.treble);
    expect(sound.wave[7]).toBe(0.5);
    const bars = sound.bars(9, true);
    // mirrored: the bass in the middle, both sides alike
    expect(bars[4 + 1]).toBe(bars[4 - 1]);
    expect(Math.max(...bars.subarray(2, 7))).toBe(Math.max(...bars));
  });

  it("comes to rest when the song stops", () => {
    const sound = new Sound();
    sound.hear(tone(1000), FRAME, { sensitivity: 0.5, reaction: 1 });
    expect(sound.moving).toBe(true);
    for (let i = 0; i < 300; i++) sound.hear(null, FRAME, { sensitivity: 0.5, reaction: 1 });
    expect(sound.moving).toBe(false);
  });
});
