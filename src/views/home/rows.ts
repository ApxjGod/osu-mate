/* rows.ts: what Home is made of, in the order it's kept in. A row that's hidden is kept with a minus. */
export const ROWS = ["tiles", "played", "picks", "added", "collections", "most", "again"] as const;
export type HomeRow = (typeof ROWS)[number];
export interface PlacedRow {
  row: HomeRow;
  on: boolean;
}

/** All rows, those that were kept first. */
export function layoutOf(kept: readonly string[]): PlacedRow[] {
  const placed = new Map<string, boolean>(kept.map((name) => [name.replace("-", ""), name[0] !== "-"] as const).filter(([name]) => (ROWS as readonly string[]).includes(name)));
  for (const row of ROWS) if (!placed.has(row)) placed.set(row, true);
  return [...placed].map(([row, on]) => ({ row: row as HomeRow, on }));
}
