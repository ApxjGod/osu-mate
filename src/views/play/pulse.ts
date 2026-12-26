/* pulse.ts: the player's pulse during a try, over the map. If the monitor says how far apart the beats are, also how
 * even they were (HRV), and where nerves seem to have set in: the pulse goes up while the HRV falls. */
import { duration } from "../../lib/format";
import { type HeartTrack, hrvCurve, nerveSpots } from "../../lib/heart-stats";
import { t } from "../../lib/i18n";
import { hardest } from "../../lib/practice";
import type { ChartData } from "../../lib/types";
import { graphHtml, songGraph } from "../../ui/song-graph";

/** The section, or nothing if it wasn't measured. `rate`: how fast the try was. */
export function pulseSection(heart: HeartTrack | null | undefined, chart: ChartData | null, rate = 1): string {
  if (!heart || heart.samples.length < 2) return "";
  const { samples, avg, max, min, fast, hrv, rr } = heart;
  const graph = songGraph(Math.max(1000, samples.at(-1)![0], chart ? Math.ceil(chart.analysis.end / 1000 + 1) * 1000 : 0));
  const low = Math.max(30, min - 8);
  const high = Math.max(low + 20, Math.min(240, max + 8));
  const y = (bpm: number): number => +((100 * (high - bpm)) / (high - low)).toFixed(2);
  const line = samples.map(([ms, bpm]) => `${graph.at(ms)} ${y(bpm)}`).join("L");

  const even = rr?.length ? hrvCurve(rr, rate) : [];
  const evenMost = 1.15 * Math.max(...even.map(([, value]) => value));
  const nerves = even.length ? nerveSpots(samples, even, rate) : [];
  // two seconds at least, or it could hardly be seen
  const wide = 1000 * rate;
  const spots = nerves.map(({ a, b, rise, drop }) => {
    const tip = t("You got nervous at {at}: pulse +{rise}, HRV −{drop} %", { at: duration(a), rise: Math.round(rise), drop: Math.round(drop * 100) });
    return `<span class="nerves" style="${graph.span(a - wide, Math.max(b, a + wide))}" data-tip="${tip}"></span>`;
  });
  const part = chart && hardest(chart);
  const [peakAt, peak] = samples.reduce((one, other) => (other[1] > one[1] ? other : one));
  const layers = `
    ${part ? `<span class="part" style="${graph.span(part.a, part.b)}" data-tip="${t("The map's fastest part")}"></span>` : ""}${spots.join("")}
    <svg class="curve" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <path class="fill" d="M${graph.at(samples[0][0])} 100L${line}V100Z"/>
      ${even.length > 1 ? `<path class="hrv" d="M${even.map(([ms, value]) => `${graph.at(ms)} ${(100 - (100 * value) / evenMost).toFixed(2)}`).join("L")}"/>` : ""}
      <path class="line" d="M${line}"/>
    </svg>
    <b class="peak" style="left:${graph.at(peakAt)}%;top:${y(peak)}%" data-tip="${t("Highest: {bpm} bpm at {at}", { bpm: peak, at: duration(peakAt) })}"></b>`;
  const legend = even.length ? `
    <span class="legend"><i class="pulse">${t("Pulse")}</i><i class="hrv" data-tip="${t("RMSSD of the 30 seconds around it. The lower, the more stress. It shows a direction, nothing exact.")}">HRV</i>${nerves.length ? `<i class="nerves">${t("Pulse climbing while the HRV falls")}</i>` : ""}</span>` : "";

  const figure = (name: string, value: number | null | undefined, unit = "bpm"): string => (value == null ? "" : `<div><i>${name}</i><b>${Math.round(value)}<small>${unit}</small></b></div>`);
  const calm = nerves.length ? t("from {at}", { at: duration(nerves[0].a) }) : t("Calm");
  return `
    <section class="section">
      <h2 class="section-title">${t("Your pulse")}</h2>
      <div class="panel">
        <div class="play-facts num">${figure(t("Average"), avg)}${figure(t("Highest"), max)}${figure(t("Lowest"), min)}${figure(t("In the fastest part"), fast)}${figure("HRV", hrv, "ms")}${even.length ? `<div><i>${t("Nerves")}</i><b>${calm}</b></div>` : ""}</div>
        ${graphHtml(graph, chart, layers, { label: t("Your pulse over the song"), kind: "of-pulse", legend })}
      </div>
    </section>`;
}
