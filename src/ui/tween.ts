/* tween.ts: how things move from one place, size or colour to another. The curves are osu!framework's
 * (MIT, ppy Pty Ltd). */

export const clamp = (v: number, low = 0, high = 1): number => Math.max(low, Math.min(high, v));

type Curve = (x: number) => number;
/** a bounce past the goal and back; `pace`: how fast it swings */
const elastic = (pace: number): Curve => (x) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 + 2 ** (-10 * x) * Math.sin(((pace * x - 0.075) * Math.PI * 2) / 0.3));

/** osu!framework's easings, from 0 to 1. */
export const ease = {
  none: (x) => x,
  in: (x) => x * x,
  out: (x) => x * (2 - x),
  inQuint: (x) => x ** 5,
  outQuint: (x) => 1 - (1 - x) ** 5,
  inSine: (x) => 1 - Math.cos((x * Math.PI) / 2),
  outSine: (x) => Math.sin((x * Math.PI) / 2),
  outExpo: (x) => (x >= 1 ? 1 : 1 - 2 ** (-10 * x)),
  outElastic: elastic(1),
  outElasticHalf: elastic(0.5),
} satisfies Record<string, Curve>;

/** Where something is that goes from one value to another in `length` ms, `ms` after it began. */
export function tween(ms: number, from: number, to: number, length: number, shape: Curve = ease.none): number {
  if (ms <= 0) return from;
  return ms < length ? from + (to - from) * shape(ms / length) : to;
}
/** How much of `length` is over, 0 to 1. */
export const share = (ms: number, length: number): number => clamp(ms / length);

/** The same few numbers for the same seed, 0 to 1: chance that looks alike whenever it's drawn. */
export function chance(seed: number): () => number {
  const wrap = 2 ** 31 - 1;
  let last = Math.floor(seed * 1000) % wrap || 1;
  return () => {
    last = (last * 16807) % wrap;
    return (last - 1) / (wrap - 1);
  };
}
