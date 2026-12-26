/* song-graph.ts: a song from its beginning to its end, with how dense it is and whatever happened in it. */
import { duration } from "../lib/format";
import type { ChartData } from "../lib/types";

export interface SongGraph {
  /** ms */
  length: number;
  /** a time as a share of it, in per cent */
  at(ms: number): number;
  /** a place from one time to another */
  span(from: number, to: number): string;
}
export function songGraph(length: number): SongGraph {
  const at = (ms: number): number => +((100 * Math.min(length, Math.max(0, ms))) / length).toFixed(3);
  return { length, at, span: (from, to) => `left:${at(from)}%;width:${(at(to) - at(from)).toFixed(3)}%` };
}

/** A value for each second as a filled shape; `most` is as high as it goes. */
export function secondsShape(graph: SongGraph, values: readonly number[], start: number, name: string): string {
  const most = Math.max(1e-9, ...values);
  let path = "";
  values.forEach((value, i) => {
    if (value > 0) path += `M${graph.at(start + i * 1000)} 100V${(100 - Math.max(5, (100 * value) / most)).toFixed(1)}H${graph.at(start + (i + 0.82) * 1000)}V100Z`;
  });
  return `<svg class="${name}" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d="${path}"/></svg>`;
}

/** The whole of it: `layers` lie over the density, from the back to the front. */
export function graphHtml(graph: SongGraph, chart: ChartData | null, layers: string, { label, kind = "", legend = "" }: { label: string; kind?: string; legend?: string }): string {
  const density = chart ? secondsShape(graph, chart.analysis.density, chart.analysis.start, "density") : "";
  return `
    <div class="song-graph ${kind}" role="img" aria-label="${label}">${density}${layers}</div>
    <div class="song-axis num"><span>0:00</span>${legend}<span>${duration(graph.length)}</span></div>`;
}
