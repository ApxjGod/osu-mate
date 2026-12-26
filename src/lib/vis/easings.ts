/* easings.ts: the easings a storyboard can ask for by number, as osu! has them (osu!framework, MIT,
 * ppy Pty Ltd). Each kind is written down as the way it slows down at the end ("out"); the other two are
 * that same curve turned around, and both halves put together. */

type Curve = (x: number) => number;

/** The curves of a kind: in, out and in-out. `both` if in-out is made from another one. */
const kind = (out: Curve, both: Curve = out): Curve[] => [
  (x) => 1 - out(1 - x),
  out,
  (x) => (x < 0.5 ? (1 - both(1 - 2 * x)) / 2 : (1 + both(2 * x - 1)) / 2),
];

const power = (n: number): Curve[] => kind((x) => 1 - (1 - x) ** n);
const sine: Curve = (x) => Math.sin((x * Math.PI) / 2);
/** never quite there by itself, so the last bit is added on the way */
const expo: Curve = (x) => 1 - 2 ** (-10 * x) + x / 1024;
const circle: Curve = (x) => Math.sqrt(Math.max(0, 1 - (1 - x) ** 2));
const back = (over: number): Curve => (x) => 1 + (x - 1) ** 2 * ((over + 1) * (x - 1) + over);
/** `pace` of 1: a swing every 0.3 */
const elastic = (pace: number, late = 0.075): Curve => (x) => 1 + 2 ** (-10 * x) * Math.sin(((pace * x - late) * Math.PI * 2) / 0.3);
const slowElastic: Curve = (x) => 1 + 2 ** (-10 * x) * Math.sin(((x - 0.1125) * Math.PI * 2) / 0.45);
const bounce: Curve = (x) => {
  // four hops, each lower: where its lowest point is and how high it stays
  const [low, height] = x < 4 / 11 ? [0, 0] : x < 8 / 11 ? [6 / 11, 0.75] : x < 10 / 11 ? [9 / 11, 0.9375] : [10.5 / 11, 0.984375];
  return 7.5625 * (x - low) ** 2 + height;
};

const [quadIn, quadOut, quadBoth] = power(2);
const [elasticIn, elasticOut, elasticBoth] = kind(elastic(1), slowElastic);
const EASINGS: Curve[] = [
  (x) => x,
  quadOut,
  quadIn,
  quadIn,
  quadOut,
  quadBoth,
  ...power(3),
  ...power(4),
  ...power(5),
  ...kind(sine).slice(0, 2),
  (x) => (1 - Math.cos(Math.PI * x)) / 2,
  ...kind(expo),
  ...kind(circle),
  elasticIn,
  elasticOut,
  elastic(0.5),
  elastic(0.25),
  elasticBoth,
  ...kind(back(1.70158), back(1.70158 * 1.525)),
  ...kind(bounce),
];

/** How far along something is at `x` (0 to 1) with easing number `which`; steadily if there's no such one. */
export const eased = (which: number, x: number): number => (EASINGS[which] ?? EASINGS[0])(x);
export const EASING_COUNT = EASINGS.length;
