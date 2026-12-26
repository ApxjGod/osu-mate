/* parts.ts: what the page of a set looks like, whether it's in the library or not: its cover, its difficulties beside
 * the one that's open, and what's known about it. */
import { esc, keysOrMode, fixed, modeLabel, srChip } from "../../lib/format";
import { t } from "../../lib/i18n";
import type { MapRow } from "../../lib/types";
import { type HeroLook, heroHtml } from "../../ui/hero";

export interface DiffLook {
  /** the page finds it by these */
  attributes: string;
  mode: number;
  stars: number;
  name: string;
  /** under its name; HTML */
  about: string;
  /** on the right */
  end?: string;
  dim?: boolean;
}

const row = ({ attributes, stars, name, about, end = "", dim }: DiffLook): string => `
  <button class="diff${dim ? " dim" : ""}" type="button" ${attributes}>${srChip(stars)}<span class="diff-text"><b>${esc(name)}</b><span>${about}</span></span>${end}</button>`;

/** The difficulties, by ruleset if there's more than one. */
export function diffsHtml(all: DiffLook[]): string {
  const modes = [...new Set(all.map(({ mode }) => mode))].sort((a, b) => a - b);
  const list = modes.map((mode) => `${modes.length > 1 ? `<h3 class="label-caps">${esc(modeLabel(mode))}</h3>` : ""}${all.filter((one) => one.mode === mode).map(row).join("")}`);
  return `<section class="diffs"><h2 class="section-title">${t("Difficulties")} <span class="section-count num">${all.length}</span></h2>${list.join("")}</section>`;
}

/** Names and what they are; both are HTML. */
export const factsHtml = (facts: [string, string][]): string => `<dl class="panel set-facts">${facts.map(([name, is]) => `<div><dt>${name}</dt><dd>${is}</dd></div>`).join("")}</dl>`;

export const setPageHtml = (hero: HeroLook, side: string): string => `
  <article class="bt hero set-top">${heroHtml(hero)}</article>
  <div class="set-main"><aside>${side}</aside><div class="set-open"></div></div>`;

const short = (value: number): string => fixed(value, Math.round(value * 10) % 10 ? 1 : 0);
/** "4K · OD 8 · HP 7.5": how it's set. */
export function settingsOf({ mode, cs, ar, od, hp, ruleset }: Pick<MapRow, "mode" | "cs" | "ar" | "od" | "ruleset"> & { hp?: number }, withKeys = true): string[] {
  return [
    ...(withKeys ? [esc(keysOrMode({ mode, cs, ruleset } as MapRow))] : []),
    ...(mode === 0 || mode === 2 ? [`CS ${short(cs)}`, `AR ${short(ar)}`] : []),
    `OD ${short(od)}`,
    ...(hp === undefined ? [] : [`HP ${short(hp)}`]),
  ];
}

/** Marks the one that's open. */
export function markOpen(page: ParentNode, open: Element | null): void {
  for (const one of page.querySelectorAll(".diff")) {
    if (one === open) one.setAttribute("aria-current", "true");
    else one.removeAttribute("aria-current");
  }
}

/** The arrow keys go from one to the next. */
export function walkDiffs(event: KeyboardEvent): void {
  const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  const from = (event.target as Element).closest(".diff");
  if (!by || !from) return;
  event.preventDefault();
  const all = [...from.closest(".diffs")!.querySelectorAll<HTMLElement>(".diff")];
  const next = all[all.indexOf(from as HTMLElement) + by];
  next?.focus();
  next?.click();
}
