/* played-row.ts: a map that was played, as a row: from the library, or as osu! knows it if it isn't there. */
import { openUrl } from "@tauri-apps/plugin-opener";
import { osuCoverUrl, osuMapUrl, osuScoreUrl, thumbUrl } from "../lib/api";
import { displayArtist, displayTitle, esc, MODE_SHORT, rankInfo, srChip } from "../lib/format";
import { mapIndexOf, playScoreTip, playTarget } from "../lib/history";
import { t } from "../lib/i18n";
import { store } from "../lib/store";
import type { Play } from "../lib/types";
import { openSet } from "../views/actions";
import { openImport } from "../views/import";
import { openMenu, type MenuEntry } from "./controls";
import { icon } from "./icons";

/** What was played, as a Play has it; and the play itself if it's about one. */
export interface Played extends Pick<Play, "map" | "beatmap" | "beatmapId" | "mode"> {
  play?: Play;
}

export interface PlayedLook {
  title: string;
  artist: string;
  version: string;
  cover: string | null;
  stars?: number;
  mine: boolean;
}
export function lookOf(played: Played): PlayedLook {
  const { map, online } = playTarget(played);
  const { unicode } = store.prefs;
  if (map) {
    const set = store.snap!.sets[map.set];
    const cover = map.bg ?? set.bg;
    return { title: displayTitle(set, unicode), artist: displayArtist(set, unicode), version: map.version, cover: cover ? thumbUrl(cover, 160) : null, stars: map.sr, mine: true };
  }
  if (online) {
    const { title, titleUnicode, artist, artistUnicode, version, setId, sr } = online;
    return { title: (unicode && titleUnicode) || title, artist: (unicode && artistUnicode) || artist, version, cover: setId ? osuCoverUrl(setId) : null, stars: sr, mine: false };
  }
  const { beatmapId: id } = played;
  return { title: t("Not in your library"), artist: "", version: id ? t("osu! difficulty {id}", { id }) : t("a difficulty that's gone"), cover: null, mine: false };
}

/** The letter for how well it was played. */
export function gradeCell(play: Play | undefined): string {
  if (!play) return `<span class="grade"></span>`;
  const { color, label } = rankInfo(play.rank);
  return `<span class="grade" style="--c:${color}" data-tip="${playScoreTip(play)}">${play.failed ? "F" : label}</span>`;
}

/** `i` is its place in the list, for what's done with it; `before` and `after` are what else is said about it. */
export function playedRow(played: Played, i: number, { before = "", after = "", kind = "", data = "" }: { before?: string; after?: string; kind?: string; data?: string } = {}): string {
  const { title, artist, version, cover, stars, mine } = lookOf(played);
  // in a list of all rulesets it's said which it was
  const ruleset = store.prefs.mode < 0 ? MODE_SHORT[played.mode as 0] ?? played.play?.ruleset : "";
  const add = !mine && played.beatmapId ? `<button class="icon-btn sm" type="button" data-do="add" data-tip="${t("Add to your library")}" aria-label="${t("Add to your library")}">${icon("download")}</button>` : "";
  return `
    <div class="played${kind && ` ${kind}`}${played.play?.failed ? " failed" : ""}" data-row="${i}" style="--i:${Math.min(i, 24)}"${data && ` ${data}`}${mine ? ` role="button" tabindex="0"` : ""}>
      ${before}
      <span class="t-art${cover ? "" : " img-missing"}">${cover ? `<img src="${cover}" alt="" loading="lazy" decoding="async">` : ""}</span>
      <span class="played-name"><b>${esc(title)}</b><span>${[ruleset, version, artist].filter(Boolean).map(esc).join(" · ")}</span></span>
      <span class="played-stars">${stars === undefined ? "" : srChip(stars)}</span>
      ${after}
      <span class="played-do">${add}</span>
    </div>`;
}

export function openPlayed({ map }: Played): void {
  const i = mapIndexOf(map);
  if (i !== undefined) openSet(store.snap!.maps[i].set, i);
}
export function addPlayed({ beatmapId }: Played): void {
  if (beatmapId) openImport(`https://osu.ppy.sh/b/${beatmapId}`);
}
export function playedMenu(played: Played, at: { x: number; y: number }): void {
  const { map, online } = playTarget(played);
  const { beatmapId, mode, play } = played;
  const [set, id] = map ? [store.snap!.sets[map.set].onlineId, map.onlineId || beatmapId] : [online?.setId, beatmapId];
  const web = (label: string, address: string): MenuEntry => ({ label, icon: "external", action: () => void openUrl(address) });
  const entries: MenuEntry[] = [];
  if (map) entries.push({ label: t("Open beatmap set"), icon: "library", action: () => openPlayed(played) });
  else if (beatmapId) entries.push({ label: t("Add to your library"), icon: "download", action: () => addPlayed(played) });
  if (set && id) entries.push(web(t("View beatmap on osu! website"), osuMapUrl(set, id, Math.max(0, mode))));
  if (play?.id) entries.push(web(t("View score on osu! website"), osuScoreUrl(play.id)));
  if (entries.length) openMenu(at, entries, { minWidth: 230 });
}
