/* counts.ts: how many there were of each: a bar with its share for everyone, and the numbers under it. */
import { num } from "../../lib/format";

export interface Counted {
  label: string;
  colour: string;
  count: number;
}
export function countsHtml(all: Counted[]): string {
  return `
    <div class="play-counts">
      <div class="shares" aria-hidden="true">${all.map(({ colour, count }) => (count ? `<i style="--c:${colour};flex-grow:${count}"></i>` : "")).join("")}</div>
      <div class="num">${all.map(({ label, colour, count }) => `<span style="--c:${colour}"><i>${label}</i><b>${num(count)}</b></span>`).join("")}</div>
    </div>`;
}
