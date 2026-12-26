/* discord-activity.ts: what the player's status in Discord says, for discord.ts. It's in English in any case,
 * as it's their friends who read it. */
import { shortDan } from "./dan";
import { displayArtist, displayTitle, fixed, holdRatio, mapPatternText } from "./format";
import { STATE, type TosuNow } from "./tosu";
import type { MapRow, SetRow } from "./types";

/** As Discord's documentation calls it (docs.discord.com, "Activity Object"). */
export interface Activity {
  type: 0 | 2;
  status_display_type: number;
  details: string;
  state: string;
  assets?: { large_image: string; large_text: string };
  /** unix ms */
  timestamps?: { start: number; end?: number };
  buttons: { label: string; url: string }[];
}
const PLAYING = 0, LISTENING = 2;
/** the member list shows the map or song, and not "osu!mate" */
const SHOW_DETAILS = 2;

const OSU = "https://osu.ppy.sh";
const words = (parts: (string | false | null | undefined)[]): string => parts.filter(Boolean).join(" · ");
const rounded = (pp: number | null): string | false => pp !== null && `${Math.round(pp)} pp`;

/** Discord refuses anything shorter than 2 letters or longer than 128. */
function fit(text: string): string {
  const one = text.trim().replace(/\s+/g, " ");
  return one.length > 128 ? `${one.slice(0, 127)}…` : one.padEnd(2);
}
function look(setId: number, about: string): Activity["assets"] {
  return setId > 0 ? { large_image: `https://assets.ppy.sh/beatmaps/${setId}/covers/list@2x.jpg`, large_text: fit(about) } : undefined;
}
function buttons(map: string | false): Activity["buttons"] {
  const own = { label: "osu!mate", url: "https://github.com/ApxjGod/osu-mate" };
  return map ? [{ label: "Map", url: `${OSU}/${map}` }, own] : [own];
}
const during = (start: number, ms: number): Activity["timestamps"] => (ms > 0 ? { start, end: start + Math.round(ms) } : { start });

/** "5.41★ · Jumpstream · Dan 6" */
export function chartWords(map: MapRow | null, rate: number): string {
  if (!map) return "";
  const known: [number, number | undefined][] = [[1, map.sr], [1.5, map.srDt], [0.75, map.srHt]];
  const stars = known.find(([at]) => Math.abs(at - rate) < 0.01)?.[1];
  return words([!!stars && `${fixed(stars, 2)}★`, mapPatternText(map), map.dan && shortDan(map.dan, holdRatio(map))]);
}

/** "187 pp · 98.42% · 412x · ♥ 142" */
export function playWords({ play }: TosuNow, pulse: number | null): string {
  const began = play.hits > 0;
  return words([
    began && rounded(play.pp),
    began && `${fixed(play.accuracy, 2)}%`,
    began && `${play.combo}x`,
    pulse !== null && `♥ ${Math.round(pulse)}`,
  ]);
}

/** While osu! is open; null in its menus. `map` and `set` if they're in the library, `start` of the play. */
export function osuActivity(now: TosuNow, map: MapRow | null, set: SetRow | null, pulse: number | null, start: number | null): Activity | null {
  const { state, results, rate } = now;
  const chart = chartWords(map, rate);
  let doing: string;
  if (state === STATE.selectPlay || state === STATE.selectEdit) doing = words(["Picking a map", chart]);
  else if (state === STATE.resultScreen && results) doing = words([rounded(results.pp), results.rank, `${fixed(results.accuracy, 2)}%`]);
  else if (state === STATE.play || state === STATE.resultScreen) doing = playWords(now, pulse) || chart || "Playing";
  else return null;
  if (!now.md5) return null;

  const name = `${now.artist} - ${now.title} [${now.version}]`;
  // osu!lazer puts Classic on everything from stable
  const mods = now.play.modList.filter((mod) => mod !== "CL").join("");
  const id = now.beatmapId || map?.onlineId;
  return {
    type: PLAYING,
    status_display_type: SHOW_DETAILS,
    details: fit(mods ? `${name} +${mods}` : name),
    state: fit(doing),
    assets: look(now.setId || set?.onlineId || 0, chart || name),
    timestamps: state === STATE.play && start !== null ? during(start, (map?.length ?? now.lastObject ?? 0) / rate) : undefined,
    buttons: buttons(!!id && id > 0 && `b/${id}`),
  };
}

/** While a song plays in osu!mate: it's `at` s of `length`. */
export function musicActivity(map: MapRow, set: SetRow, at: number, length: number, rate: number, unicode: boolean, now = Date.now()): Activity {
  const id = set.onlineId ?? 0;
  return {
    type: LISTENING,
    status_display_type: SHOW_DETAILS,
    details: fit(displayTitle(set, unicode)),
    state: fit(`by ${displayArtist(set, unicode)}`),
    assets: look(id, words([map.version, chartWords(map, rate)])),
    timestamps: during(now - Math.round((at / rate) * 1000), (length / rate) * 1000),
    buttons: buttons(id > 0 && `beatmapsets/${id}`),
  };
}
