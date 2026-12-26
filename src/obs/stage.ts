/* stage.ts: the visualizer as a source for OBS (/obs/stage). It's the app's own (views/vis), only that its song is
 * the one in osu!, and that it's there while a map is on.
 *
 * In the address: `style`; `bg=none` for lights and words over the game and nothing else; `title`, `stats` and
 * `react` as 0 or 1; `idle=1` to keep it on in song select, with osu!mate's own music when osu! is quiet. */
import { t } from "../lib/i18n";
import { DEFAULT_PREFS } from "../lib/store";
import { STATE } from "../lib/tosu";
import type { VisPrefs } from "../lib/types";
import type { FeelFrame } from "../lib/vis/feel";
import type { VisHost } from "../views/vis/host";
import type { Place } from "../views/vis/scene";
import { STYLES, Visualizer } from "../views/vis/visualizer";
import { SongInOsu } from "./hearing";
import { artUrl, audioUrl, heard, options, parts } from "./link";
import { inMap, live } from "./live";

interface Track {
  title: string;
  artist: string;
  version: string;
  bg: string | null;
  audio: string | null;
  beats: number[];
  kiai: number[];
  /** tells one from another */
  id: string;
}
const NOTHING_KNOWN = { bg: null, audio: null, beats: [], kiai: [] };
const idOf = (whose: string, { audio, bg, beats }: Omit<Track, "id">): string => [whose, audio, bg, beats.length].join();

export interface Show {
  /** what there's room for */
  place: () => Partial<Place>;
  prefs: () => VisPrefs;
  /** how the play goes; asked once a frame */
  feel: (dt: number, now: number) => FeelFrame | null;
  /** osu!mate's music too, while osu! has none */
  own?: boolean;
}

/** The visualizer on a canvas. What's returned draws it, `dt` seconds after the last time. */
export function visualizerOn(canvas: HTMLCanvasElement, { place, prefs, feel, own = false }: Show): (dt: number) => void {
  const song = new SongInOsu();
  let track: Track | null = null;
  let fromOsu = true;
  let [playing, rate, position] = [false, 1, 0];

  const host: VisHost = {
    place, prefs, artUrl,
    playing: () => playing,
    rate: () => rate,
    position: () => position,
    latency: () => 0,
    analysers: () => song.at(position),
    play: (dt, now) => (fromOsu ? feel(dt, now) : null),
    timing: async () => ({ beats: track?.beats ?? [], kiai: track?.kiai ?? [] }),
    video: async () => null,
  };
  const visualizer = new Visualizer(canvas, () => {}, host);
  heard.on("config", () => visualizer.sync());

  /** From osu!, if there's a map or a song on in it. */
  function inOsu(): Track | null {
    const { now } = live;
    if (!now?.md5) return null;
    const map = parts.map?.md5 === now.md5 ? parts.map : null;
    const version = map ? `${map.version} · ${t("mapped by {name}", { name: map.creator })}` : now.version;
    const what = { ...NOTHING_KNOWN, ...(map ?? now), version };
    return { ...what, id: idOf(now.md5, what) };
  }

  function follow(): Track | null {
    const { now } = live;
    const at = live.song();
    const mine = own ? parts.player : null;
    fromOsu = !mine || (!!now?.md5 && (!!at?.playing || inMap(now.state) || !mine.playing));
    if (fromOsu) {
      playing = !!at?.playing;
      position = at?.pos ?? position;
      rate = now?.rate ?? 1;
      return inOsu();
    }
    ({ playing, rate } = mine!);
    position = mine!.pos + (playing ? ((Date.now() - mine!.at) / 1000) * rate : 0);
    return { ...mine!, id: idOf(`${mine!.title} ${mine!.version}`, mine!) };
  }

  return (dt) => {
    const next = follow();
    if (next?.id !== track?.id) {
      track = next;
      if (next) visualizer.setTrack({ ...next, mapId: next.id });
      void song.load(next?.audio ? audioUrl(next.audio) : null);
    }
    visualizer.frame(dt, { top: 0, bottom: 0, drop: 0 });
  };
}

/** What's set in the app, but as the address wants it. Pictures that move would only be more to do for a PC that
 * plays and streams. */
function wanted(): VisPrefs {
  const prefs: VisPrefs = { ...DEFAULT_PREFS.visualizer, ...parts.config?.vis, video: false, storyboard: false };
  prefs.style = STYLES.find(({ id }) => id === options.get("style"))?.id ?? prefs.style;
  for (const name of ["title", "stats", "react"] as const) if (options.has(name)) prefs[name] = options.get(name) !== "0";
  return prefs;
}

export function start(root: HTMLElement): void {
  const canvas = document.createElement("canvas");
  canvas.className = "lights";
  root.append(canvas);
  const always = options.get("idle") === "1";
  const over = options.get("bg") === "none";
  const draw = visualizerOn(canvas, { own: always, prefs: wanted, place: () => ({ over, lights: true, strip: null, whole: true }), feel: (dt, now) => live.feel.frame(dt, now) });
  eachFrame((dt) => {
    canvas.classList.toggle("out", !always && !live.begun && live.now?.state !== STATE.resultScreen);
    draw(dt);
  });
}

/** Calls it with the seconds since the last frame, and the time now in ms. */
export function eachFrame(draw: (dt: number, ms: number) => void): void {
  let last = performance.now();
  const next = (ms: number): void => {
    draw(Math.max(0, Math.min(0.1, (ms - last) / 1000)), ms);
    last = ms;
    requestAnimationFrame(next);
  };
  requestAnimationFrame(next);
}
