/* patterns.ts: what an osu!mania chart is made of: its patterns with their speeds, its chords, and what each lane and
 * hand has to do. */
import { CORE_PATTERNS, MODE_LABEL, patternGroups, SV_AMOUNT } from "../../lib/dan";
import { esc, num } from "../../lib/format";
import { t } from "../../lib/i18n";
import type { ChartData } from "../../lib/types";
import { laneTone } from "../../ui/playfield";

const share = (part: number, of: number): number => Math.round((100 * part) / (of || 1));
const sum = (all: readonly number[]): number => all.reduce((total, one) => total + one, 0);

export function patternsHtml({ report, analysis, keys }: ChartData, rate: number): string {
  const groups = report ? patternGroups(report) : [];
  const most = Math.max(1, ...groups.map(({ amount }) => amount));
  const rows = groups.map(({ pattern, amount, bpm, mixed, specific }) => {
    const { label, hint } = CORE_PATTERNS[pattern];
    const parts = specific.filter(([, of]) => of >= 0.01).slice(0, 3).map(([name, of]) => `${esc(name)} ${Math.round(of * 100)}%`);
    return `
      <div data-tip="${esc(hint)}${mixed ? ` ${t("(mixed speeds, around this one)")}` : ""}">
        <span>${label}</span><i><s style="width:${((100 * amount) / most).toFixed(1)}%"></s></i><em class="num">${bpm ? `${mixed ? "~" : ""}${Math.round(bpm * rate)} BPM` : ""}</em>
        ${parts.length ? `<small class="num">${parts.join(" · ")}</small>` : ""}
      </div>`;
  });
  const kind = report ? [`<b>${esc(report.category)}</b>`, MODE_LABEL[report.mode], report.svAmount >= SV_AMOUNT && `<span data-tip="${t("Scroll speed changes for {s} s of the chart", { s: Math.round(report.svAmount / 1000) })}">SV</span>`] : [];

  const { chords, lanes, notes } = analysis;
  const names = [t("Singles"), t("Jumps"), t("Hands"), t("Quads+")];
  const used = chords.map((count, i) => ({ count, i, of: share(count, sum(chords)) })).filter(({ count }) => count);
  const fullest = Math.max(1, ...lanes);
  const half = Math.floor(keys / 2);
  const [left, right] = [sum(lanes.slice(0, half)), sum(lanes.slice(keys - half))];
  const hands = t("Left hand {left} · right hand {right}", { left: `<b>${share(left, left + right)}%</b>`, right: `<b>${share(right, left + right)}%</b>` });
  const middle = keys % 2 ? ` · ${t("middle column {pct}% of all notes", { pct: share(lanes[half], notes) })}` : "";
  return `
    <section>
      <h3 class="label-caps">${t("Patterns")}</h3>${kind.length ? `<p class="kind">${kind.filter(Boolean).join(" · ")}</p>` : ""}
      ${rows.length ? `<div class="bars">${rows.join("")}</div>` : `<p class="chart-note">${t("Light throughout: no pattern stands out.")}</p>`}
    </section>
    <section>
      <h3 class="label-caps">${t("Chords")}</h3>
      <div class="chords" aria-hidden="true">${used.map(({ count, i }) => `<i data-size="${i + 1}" style="flex-grow:${count}"></i>`).join("")}</div>
      <p class="chord-names">${used.map(({ i, of }) => `<span><i data-size="${i + 1}"></i>${names[i]} <b class="num">${of}%</b></span>`).join("")}</p>
      <h3 class="label-caps">${t("Columns")}</h3>
      <div class="lanes">${lanes.map((count, lane) => `<i class="${laneTone(lane, keys)}" style="height:${Math.max(4, (100 * count) / fullest).toFixed(1)}%" data-tip="${t("Column {i}: {n} notes", { i: lane + 1, n: num(count) })}"></i>`).join("")}</div>
      ${keys > 1 ? `<p class="chart-note num">${hands}${middle}</p>` : ""}
    </section>`;
}
