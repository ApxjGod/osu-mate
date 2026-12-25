/* cards.ts — what the pages that show maps share, so they all read like the library: its cover
 * card, its grid and its placeholders. The styles are the library's (library.css). */
import { esc, modeLabel, srColor, stars } from "../lib/format";
import { t } from "../lib/i18n";
import { icon } from "./icons";

/** the library's grid: cards at least this wide, this far apart */
export const CARD_GAP = 18;
export const CARD_MIN = 212;
/** difficulties drawn under a card before "+n" */
const STRIP_MAX = 12;

export function gridOf(width: number): { cols: number; cardW: number } {
  const cols = Math.max(1, Math.floor((width + CARD_GAP) / (CARD_MIN + CARD_GAP)));
  return { cols, cardW: (width - CARD_GAP * (cols - 1)) / cols };
}

/** "7K", "4K / 7K", or the ruleset when it isn't mania. */
export function keysText(maps: readonly { mode: number; cs: number }[]): string {
  const keys = [...new Set(maps.filter((m) => m.mode === 3).map((m) => Math.round(m.cs)))].sort((a, b) => a - b);
  const modes = new Set(maps.map((m) => m.mode));
  if (keys.length && modes.size === 1) return keys.length > 3 ? `${keys[0]}–${keys[keys.length - 1]}K` : keys.map((k) => `${k}K`).join(" / ");
  if (modes.size === 1) return modeLabel(maps[0].mode).replace("osu!", "") || "osu!";
  return t("{n} modes", { n: modes.size });
}

/** A card's last line: a tick per difficulty (easiest first) and what they span, or `end`. */
export function cardDiffs(srs: readonly number[], end?: string): string {
  const lo = srs[0] ?? 0;
  const hi = srs.reduce((m, x) => Math.max(m, x), 0);
  const ticks = srs.slice(0, STRIP_MAX).map((sr) => `<i${sr >= 7.7 ? ` class="deep"` : ""} style="--c:${srColor(sr)}"></i>`).join("");
  const more = srs.length > STRIP_MAX ? `<span class="card-more">+${srs.length - STRIP_MAX}</span>` : "";
  return `<div class="card-diffs"><span class="card-strip">${ticks}${more}</span><span class="card-range num">${end ?? (lo === hi ? stars(hi) : `${stars(lo)}–${stars(hi)}`)}</span></div>`;
}

export interface OnlineCard {
  /** osu!'s id of the set, for its cover */
  set: number;
  title: string;
  artist: string;
  badge: string;
  /** the line under the artist (cardDiffs) */
  diffs: string;
  /** attributes and classes the page finds the card by */
  attrs: string;
  cls?: string;
  /** what's on the cover besides the badge: what can be done with the set */
  over?: string;
}

/** The library's play button, for a set's preview (ui/preview.ts). */
export const previewButton = (): string => `<button class="card-play br-play" type="button" aria-label="${t("Play the preview")}">${icon("play", "ic-play")}${icon("pause", "ic-pause")}</button>`;

/** A set that isn't in the library, drawn as the library draws its own. */
export function onlineCard(c: OnlineCard): string {
  return `
    <div class="card${c.cls ? ` ${c.cls}` : ""}" ${c.attrs} role="button" tabindex="0">
      <div class="card-art"><img src="https://assets.ppy.sh/beatmaps/${c.set}/covers/card@2x.jpg" alt="" loading="lazy" decoding="async" />${c.badge}${c.over ?? ""}</div>
      <div class="card-title">${esc(c.title)}</div>
      <div class="card-sub">${esc(c.artist)}</div>
      ${c.diffs}
    </div>`;
}

/** Placeholders in the place of `n` cards, so nothing shifts when they come. */
export function ghostCards(n: number): string {
  const line = (cls: string, w: number) => `<div class="${cls} card-ghost-line">&#8203;<i class="skeleton" style="width:${w}%"></i></div>`;
  return Array.from({ length: n }, (_, i) => `<div class="card card-ghost" aria-hidden="true"><div class="card-art skeleton"></div>${line("card-title", 52 + ((i * 37) % 34))}${line("card-sub", 30 + ((i * 23) % 26))}<div class="card-diffs"></div></div>`).join("");
}

/** Covers fade in once loaded; one that can't leaves the placeholder. */
export function wireCovers(el: HTMLElement): void {
  el.addEventListener("load", (e) => (e.target as HTMLElement).classList?.add("loaded"), true);
  el.addEventListener("error", (e) => {
    const img = e.target as HTMLElement;
    if (img.tagName !== "IMG") return;
    img.parentElement?.classList.add("img-missing");
    img.remove();
  }, true);
}
