/* keep.ts: things that take a while to make and are kept for the next time. */

/** What's kept under a name, or made now. If there are too many, the one not used for longest goes. */
export function firstOut<T>(kept: Map<string, T>, name: string, most: number, make: () => T, gone?: (thing: T) => void): T {
  const thing = kept.get(name) ?? make();
  // a map keeps its order, so what's used goes to the end again
  kept.delete(name);
  kept.set(name, thing);
  if (kept.size > most) {
    const [oldest, old] = kept.entries().next().value!;
    kept.delete(oldest);
    gone?.(old);
  }
  return thing;
}
