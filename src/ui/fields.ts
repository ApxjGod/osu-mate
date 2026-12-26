/* fields.ts: a chart's playfield, whichever of the four rulesets it's for. */
import { CatchReplay } from "../lib/catch-replay";
import type { Mod } from "../lib/mods";
import { OsuReplay } from "../lib/osu-replay";
import { type Judged, ManiaReplay, maniaWindows, MISS, playedNotes, playedOd } from "../lib/replay";
import type { Press } from "../lib/retime";
import { scrollSpeed, scrollsUp } from "../lib/scroll";
import type { LoadedSkin } from "../lib/skin/skins";
import { TaikoReplay } from "../lib/taiko-replay";
import type { ChartData, SkinList } from "../lib/types";
import { loadCatchSkin } from "./catch/load";
import { CatchPlayfield } from "./catch/playfield";
import { Combo } from "./flashlight";
import { loadManiaSkin } from "./mania/load";
import { ManiaPlayfield } from "./mania/playfield";
import { loadOsuSkin } from "./osu/load";
import { OsuPlayfield } from "./osu/playfield";
import { loadTaikoSkin } from "./taiko/load";
import { TaikoPlayfield } from "./taiko/playfield";

/** Someone's play, as its replay has it. */
export interface Play {
  frames: number[];
  mods: string[];
  rate: number;
  /** the difficulty's, without mods */
  od: number;
}

/** A play on the playfield, judged. */
export interface Watched {
  replay: Judged;
  combo: Combo;
  presses: Press[];
}

interface Playfield<Skin, Replay> {
  readonly data: ChartData;
  setSkin(skin: Skin): void;
  setMods(mods: readonly Mod[]): void;
  setPlay(replay: Replay | null): void;
  combo(): Combo;
}

/** What's different from ruleset to ruleset. */
interface Ruleset<Skin, Replay extends Judged, Field extends Playfield<Skin, Replay>> {
  has(chart: ChartData): boolean;
  wear(skin: LoadedSkin, list: SkinList, chart: ChartData): Promise<Skin>;
  make(canvas: HTMLCanvasElement, chart: ChartData, skin: Skin): Field;
  draw(field: Field, t: number, rate: number): void;
  judge(field: Field, play: Play): Replay;
  /** when the chart has one of its objects */
  timeOf(field: Field, play: Play): (object: number) => number;
}

export interface Field {
  readonly data: ChartData;
  draw(t: number, rate: number): void;
  /** the combo of someone who misses nothing */
  combo(): Combo;
  setMods(mods: readonly Mod[]): void;
  /** Gets a skin ready; it's on once what comes back is called. */
  wear(skin: LoadedSkin, list: SkinList): Promise<() => void>;
  /** Shows a play, or everything hit as it should be. */
  watch(play: Play | null): Watched | null;
  /** Another play's cursor besides `beside`, a play with those mods; only osu! can do that. */
  ghost?(play: Play | null, beside: readonly string[]): Watched | null;
}

function comboOf(replay: Judged): Combo {
  const nested = replay instanceof OsuReplay ? replay.nestedCombo : [];
  return new Combo([...replay.judgements.map(({ time, result }) => [time, result === MISS ? -1 : 1] as const), ...nested]);
}

function watched(replay: Judged, timeOf: (object: number) => number): Watched {
  const presses = replay.judgements
    .filter(({ tail }) => !tail)
    .map(({ obj, offset, result, time }): Press => {
      const note = timeOf(obj);
      if (!Number.isNaN(offset)) return { note, at: time };
      // osu!catch has nothing to press: what's caught is caught on time
      return { note, at: result === MISS ? null : note };
    });
  return { replay, combo: comboOf(replay), presses };
}

type Open = (canvas: HTMLCanvasElement, chart: ChartData, skin: LoadedSkin, list: SkinList) => Promise<Field>;
interface Entry {
  has: (chart: ChartData) => boolean;
  open: Open;
}

function ruleset<Skin, Replay extends Judged, Field_ extends Playfield<Skin, Replay>>(
  { has, wear, make, draw, judge, timeOf }: Ruleset<Skin, Replay, Field_>,
  more?: (field: Field_) => Partial<Field>,
): Entry {
  /** The skin, or what's drawn without one if it can't be read. */
  const dress = async (skin: LoadedSkin, list: SkinList, chart: ChartData): Promise<Skin> => {
    try {
      return await wear(skin, list, chart);
    } catch (error) {
      console.warn("[skin]", skin.entry.name, error);
      return wear({ entry: skin.entry, chain: [], own: null }, list, chart);
    }
  };
  const open: Open = async (canvas, chart, skin, list) => {
    const field = make(canvas, chart, await dress(skin, list, chart));
    return {
      data: chart,
      draw: (t, rate) => draw(field, t, rate),
      combo: () => field.combo(),
      setMods: (mods) => field.setMods(mods),
      wear: async (next, all) => {
        const ready = await dress(next, all, chart);
        return () => field.setSkin(ready);
      },
      watch: (play) => {
        const replay = play && judge(field, play);
        field.setPlay(replay);
        return replay && watched(replay, timeOf(field, play!));
      },
      ...more?.(field),
    };
  };
  return { has, open };
}

const judgeOsu = ({ chart }: OsuPlayfield, { frames, od, mods, rate }: Play): OsuReplay => new OsuReplay(chart, frames, playedOd(od, mods), rate);
/** these make other circles, so a ghost with others of them can't be judged on this chart */
const REMAKE = ["HR", "EZ", "MR", "DA"];

const RULESETS: Entry[] = [
  ruleset(
    {
      has: ({ osu }) => !!osu,
      wear: loadOsuSkin,
      make: (canvas, chart, skin) => new OsuPlayfield(canvas, chart, skin),
      draw: (field, t) => field.draw(t),
      judge: judgeOsu,
      timeOf: ({ chart }) => (object) => chart.time[object],
    },
    (field) => ({
      ghost: (play, beside) => {
        const differs = (mod: string): boolean => beside.includes(mod) !== play?.mods.includes(mod);
        // Hard Rock turns the map upside down: its cursor has to be turned back
        field.setGhost(play && (differs("HR") ? play.frames.map((value, i) => (i % 4 === 2 ? 384 - value : value)) : play.frames));
        return play && !REMAKE.some(differs) ? watched(judgeOsu(field, play), (object) => field.chart.time[object]) : null;
      },
    }),
  ),
  ruleset({
    has: ({ taiko }) => !!taiko,
    wear: loadTaikoSkin,
    make: (canvas, chart, skin) => new TaikoPlayfield(canvas, chart, skin),
    draw: (field, t, rate) => field.draw(t, rate),
    judge: ({ data }, { frames, od, mods }) => new TaikoReplay(data.taiko!, frames, playedOd(od, mods), mods),
    timeOf: ({ data }) => (object) => data.taiko!.objects[object * 5],
  }),
  ruleset({
    has: (chart) => !!chart.catch,
    wear: loadCatchSkin,
    make: (canvas, chart, skin) => new CatchPlayfield(canvas, chart, skin),
    draw: (field, t) => field.draw(t),
    judge: ({ chart }, { frames }) => new CatchReplay(chart, frames),
    timeOf: ({ chart }) => (object) => chart.times[object],
  }),
  ruleset({
    has: ({ keys }) => keys > 0,
    wear: (skin, _list, { keys }) => loadManiaSkin(skin, keys),
    make: (canvas, chart, skin) => new ManiaPlayfield(canvas, chart, skin),
    draw: (field, t, rate) => field.draw(t, scrollSpeed().ms * rate, scrollsUp(), rate),
    judge: ({ data }, { frames, od, mods, rate }) => new ManiaReplay(playedNotes(data.notes, mods), data.keys, frames, maniaWindows(od, mods, rate)),
    timeOf: ({ data }, { mods }) => {
      const notes = playedNotes(data.notes, mods);
      return (object) => notes[object * 3];
    },
  }),
];

export const canShow = (chart: ChartData): boolean => !!RULESETS[chart.mode]?.has(chart);

export function openField(canvas: HTMLCanvasElement, chart: ChartData, skin: LoadedSkin, list: SkinList): Promise<Field> {
  if (!canShow(chart)) return Promise.reject(new Error("nothing to play in this chart"));
  return RULESETS[chart.mode].open(canvas, chart, skin, list);
}
