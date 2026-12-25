/* home-rows.ts — Home's rows, and the order they're kept in (a minus: hidden). */
export const ROWS = ["tiles", "played", "picks", "added", "collections", "most", "again"] as const;
export type HomeRow = (typeof ROWS)[number];

/** The kept list made whole: unknown names go, rows it lacks come at the end. */
export function layoutOf(saved: readonly string[]): { row: HomeRow; on: boolean }[] {
  const out: { row: HomeRow; on: boolean }[] = [];
  for (const s of saved) {
    const row = s.replace(/^-/, "") as HomeRow;
    if (ROWS.includes(row) && !out.some((x) => x.row === row)) out.push({ row, on: !s.startsWith("-") });
  }
  for (const row of ROWS) if (!out.some((x) => x.row === row)) out.push({ row, on: true });
  return out;
}
