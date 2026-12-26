/* sorted.ts: looking things up in lists that are sorted by time (or by anything that only grows). */

/** Where the first value is that `ok` says yes to, if everything after it is one too. */
function search(count: number, ok: (i: number) => boolean): number {
  let [low, high] = [0, count];
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (ok(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** The first value that is `t` or more. `stride`: only every so many values counts. */
export const firstFrom = (list: ArrayLike<number>, t: number, stride = 1): number => search(Math.floor(list.length / stride), (i) => list[i * stride] >= t);
/** The first value that is more than `t`: also how many aren't. */
export const firstAfter = (list: ArrayLike<number>, t: number, stride = 1): number => search(Math.floor(list.length / stride), (i) => list[i * stride] > t);

/** A place between two neighbours in a list: after `i`, and how much of the way to the next. */
export type Between = [i: number, share: number];

/** Where `t` is among the times; at the first or last one if it's outside them. */
export function between(times: ArrayLike<number>, t: number): Between {
  const i = firstAfter(times, t) - 1;
  if (i < 0) return [0, 0];
  return i + 1 < times.length ? [i, (t - times[i]) / (times[i + 1] - times[i])] : [i, 0];
}

/** What a value that moves straight from one to the next is there. */
export const valueAt = (values: ArrayLike<number>, [i, share]: Between): number => (share ? values[i] + (values[i + 1] - values[i]) * share : values[i]);

/** When a growing value first gets to `goal`; Infinity if it never does. */
export function whenReached(times: ArrayLike<number>, values: ArrayLike<number>, goal: number): number {
  const i = firstFrom(values, goal);
  if (i >= values.length) return Infinity;
  if (!i) return times[0];
  return times[i - 1] + ((goal - values[i - 1]) / (values[i] - values[i - 1])) * (times[i] - times[i - 1]);
}
