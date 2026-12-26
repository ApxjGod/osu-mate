/* words.ts: pools and matches in a few words and marks, the same wherever they're shown. */
import { osuCoverUrl, thumbUrl } from "../../lib/api";
import { esc, fixed, relativeTime } from "../../lib/format";
import { locale, t } from "../../lib/i18n";
import { type Match, type MatchState, matchState, type PlayedGame, type Side, slotOfBeatmap } from "../../lib/matches";
import { kindInfo, type Pool, type SlotChart } from "../../lib/pools";
import { icon } from "../../ui/icons";

/** A slot or a kind in its colour, which is the same everywhere. */
export const codeTag = (code: string, more = ""): string => `<span class="slot-code" style="--k:${kindInfo(code.replace(/\d+$/, "")).color}"${more}>${esc(code)}</span>`;

/** A map's picture: the library's, else osu!'s. */
export const pictureOf = ({ bg, setId, online }: SlotChart, width: number): string => (bg ? thumbUrl(bg, width) : setId && online ? osuCoverUrl(setId) : "");
export const artHtml = (address: string): string => `<span class="t-art${address ? "" : " img-missing"}">${address ? `<img src="${esc(address)}" alt="" loading="lazy" decoding="async">` : ""}</span>`;

/** "4.10★", or from the lowest to the highest. */
export function starSpan(stars: number[]): string {
  if (!stars.length) return "";
  const [low, high] = [Math.min(...stars), Math.max(...stars)].map((value) => fixed(value, 2));
  return low === high ? `${low}★` : `${low}–${high}★`;
}

const clock = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export const matchTime = (at: number): string => clock.format(at);

export const stateIn = (pool: Pool, match: Match): MatchState => matchState(match, (beatmap) => slotOfBeatmap(pool, beatmap));
export const sideName = (match: Match, side: Side): string => match[side] || (side === "red" ? t("Red") : t("Blue"));

/** Where a match stands. */
export function standing(match: Match, { status, winner }: MatchState): string {
  if (status === "live") return t("Live");
  if (status === "done") return winner ? t("{side} won", { side: sideName(match, winner) }) : t("Over");
  return match.at ? `${matchTime(match.at)} · ${relativeTime(match.at)}` : t("No date yet");
}

export function chosenBy(match: Match, { tiebreaker, pickedBy }: PlayedGame): string {
  if (tiebreaker) return t("Tiebreaker");
  return pickedBy ? t("{side}'s pick", { side: sideName(match, pickedBy) }) : "";
}

export const emptyHtml = (art: Parameters<typeof icon>[0], title: string, text: string, more = ""): string =>
  `<div class="empty-state pool-empty">${icon(art)}<div class="empty-title">${title}</div><div class="empty-sub">${text}</div>${more}</div>`;
