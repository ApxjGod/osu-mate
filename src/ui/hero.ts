/* hero.ts: a map's cover with what it's about on it, on top of Home and of the pages about plays. */
import { thumbUrl } from "../lib/api";
import { pct, rankInfo } from "../lib/format";
import { t } from "../lib/i18n";
import { rankNumber } from "../lib/live";
import { canGoBack } from "../lib/router";
import { icon } from "./icons";

export interface HeroLook {
  cover?: string | null;
  label: string;
  title: string;
  /** what's under the title; it's HTML, as are `buttons` and `result` */
  about: string;
  buttons: string;
  result?: string;
  /** the set it's about, for its menu */
  set?: number;
  back?: boolean;
}
export function heroHtml({ cover, label, title, about, buttons, result = "", set, back }: HeroLook): string {
  const name = t("Back");
  return `
    <div class="bt-cover${cover ? "" : " img-missing"}">${cover ? `<img src="${thumbUrl(cover, 960)}" alt="" decoding="async">` : ""}</div>
    ${back && canGoBack() ? `<button class="icon-btn hero-back" type="button" data-do="back" data-tip="${name}" aria-label="${name}">${icon("arrow-left")}</button>` : ""}
    <div class="hero-text"${set === undefined ? "" : ` data-set="${set}"`}>
      <span class="label-caps">${label}</span>
      <h2 class="bt-title">${title}</h2>
      <p>${about}</p>
      <div class="hero-do">${buttons}</div>
    </div>
    ${result}`;
}

/** A number in its corner, with a letter before it if there's one. */
export function heroResult({ value, note, letter, colour, good }: { value: string; note: string; letter?: string; colour?: string; good?: boolean }): string {
  return `<div class="hero-result"${colour ? ` style="--c:${colour}"` : ""}>${letter ? `<strong>${letter}</strong>` : ""}<div><b class="num">${value}</b><span class="num${good ? " up" : ""}">${note}</span></div></div>`;
}

/** A pass against the best before it. */
export function passResult(rank: string | null, accuracy: number, before: number | null): string {
  const { color, label } = rankInfo(rankNumber(rank));
  const by = accuracy - (before ?? 0);
  const best = before === null || by > 1e-9;
  const note = before === null ? t("First pass") : best ? t("New best, +{d}", { d: pct(by) }) : t("{d} to your best", { d: pct(-by) });
  return heroResult({ value: pct(accuracy), note, letter: label, colour: color, good: best });
}
