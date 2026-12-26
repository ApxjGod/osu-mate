/* practice.ts: "Practice next" as it looks in both games: for each skill, the weakest first, some maps that ask a bit
 * more of it than the player has shown so far. */
import { esc, fixed, num } from "../../lib/format";
import { t } from "../../lib/i18n";
import type { Source } from "../../lib/web-maps";
import { icon, type IconName } from "../../ui/icons";
import { sourceNote } from "../../ui/mine-chip";
import { type Row, rowsHtml } from "./rows";

/** skills until "All {n} skillsets" */
const FEW = 4;

export interface PracticeGroup {
  id: string;
  name: string;
  /** the skill, and what the maps should be */
  from: number | null;
  lo: number;
  hi: number;
  rows: Row[];
  /** before them, or why there are none */
  note?: string;
  /** others below, from somebody's plays */
  others?: { title: string; rows: Row[] };
  /** there are more of them; true if they're shown */
  more?: boolean;
}

export const button = (what: string, label: string, name: IconName | "" = "", look = "btn-ghost"): string =>
  `<button class="btn btn-sm ${look}" type="button" data-do="${what}">${name && icon(name)}<span>${label}</span></button>`;

/** `body`: instead of the skills, as long as there are none. */
export function practiceHtml({ source, tools = "", filters = "", groups = [], all = false, body }: {
  source: Source; tools?: string; filters?: string; groups?: PracticeGroup[]; all?: boolean; body?: string;
}): string {
  const some = groups.length > FEW ? button("all", all ? t("Weakest only") : t("All {n} skillsets", { n: num(groups.length) })) : "";
  return `
    <section class="section skill-practice">
      <header class="skill-section"><div><h2 class="section-title">${t("Practice next")}</h2><p>${t("For the skillsets you're weakest in, just a bit harder than your best.")}</p></div><div>${some}${tools}</div></header>
      ${sourceNote(source)}${filters}
      ${body ?? `<div class="practice-groups">${(all ? groups : groups.slice(0, FEW)).map(groupHtml).join("")}</div>`}
    </section>`;
}

function groupHtml({ id, name, from, lo, hi, rows, note, others, more }: PracticeGroup): string {
  const band = t("{lo} to {hi}", { lo: fixed(lo, 2), hi: fixed(hi, 2) });
  return `
    <section class="panel" data-skill="${esc(id)}">
      <header><h3>${esc(name)}</h3><span class="num">${from === null ? t("No passes yet") : t("{value} now", { value: fixed(from, 2) })} · ${t("aiming at {band}", { band })}</span></header>
      ${note ? `<p class="chart-note">${note}</p>` : ""}${rows.length ? rowsHtml(rows) : ""}
      ${more === undefined ? "" : button("more", more ? t("Show fewer") : t("Show more"))}
      ${others ? `<h4 class="label-caps">${others.title}</h4>${rowsHtml(others.rows)}` : ""}
    </section>`;
}
