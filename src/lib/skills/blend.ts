/* blend.ts: many ratings made into one, as Etterna does it (MinaCalc's aggregate_skill), so that the numbers
 * can be compared with Etterna's. A rating holds as long as the values above it make up for it, and one far
 * above it can't do that alone. */

/** Numerical Recipes in C, 6.2: a Chebyshev fit, right to 1.2e-7 of the value. The first is the constant. */
const FIT = [-1.26551223, 1.00002368, 0.37409196, 0.09678418, -0.18628806, 0.27886807, -1.13520398, 1.48851587, -0.82215223, 0.17087277];
function erfc(x: number): number {
  const t = 1 / (1 + Math.abs(x) / 2);
  const value = t * Math.exp(FIT.reduceRight((sum, part) => sum * t + part, 0) - x * x);
  return x < 0 ? 2 - value : value;
}

/** What skillsets are multiplied with at the end, and what the overall rating is. */
export const SKILLSET_FACTOR = 1.05;
export const OVERALL_FACTOR = 1.125;

/** `sorted`: the highest is the first already. */
export function aggregate(values: readonly number[], steepness = 0.1, factor = SKILLSET_FACTOR, sorted = false): number {
  if (!values.length) return 0;
  const falling = sorted ? values : [...values].sort((a, b) => b - a);
  const holds = (rating: number): boolean => {
    let above = 0;
    for (const value of falling) {
      if (value <= rating) break;
      above += 2 / erfc(steepness * (value - rating)) - 2;
    }
    return above > 2 ** (rating / 10);
  };
  // always as far as it holds, then on in steps half as long
  let rating = 0;
  let step = 10.24;
  for (let i = 0; i < 11; i++, step /= 2) while (holds(rating + step)) rating += step;
  // and one more of the last steps
  return Math.max(0, Math.min(100, (rating + step * 2) * factor));
}
export const overallOf = (skillsets: readonly number[]): number => aggregate(skillsets, 0.1, OVERALL_FACTOR);
