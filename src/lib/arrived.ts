/** Splits what's awaited into the maps that are here (their library ids) and the rest. */
export function arrived(beatmaps: readonly number[], maps: readonly { id: string; onlineId?: number | null }[]): { here: string[]; rest: number[] } {
  const want = new Set(beatmaps);
  const found = new Set<number>();
  const here: string[] = [];
  for (const m of maps) {
    if (!m.onlineId || !want.has(m.onlineId)) continue;
    found.add(m.onlineId);
    here.push(m.id);
  }
  return { here, rest: [...want].filter((id) => !found.has(id)) };
}
