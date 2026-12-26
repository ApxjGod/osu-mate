/* remember.ts: what was worked out last, for as long as nothing it came from is another one. */

/** Gives back what `work` said last time if all of `from` are still the same. */
export function remembering<T>(): (from: readonly unknown[], work: () => T) => T {
  let last: { from: readonly unknown[]; what: T } | null = null;
  return (from, work) => {
    if (last?.from.length !== from.length || from.some((one, i) => !Object.is(one, last!.from[i]))) last = { from, what: work() };
    return last!.what;
  };
}
