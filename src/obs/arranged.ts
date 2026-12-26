/* arranged.ts: the live overlay while it's arranged in the app (views/hud-editor.ts). Nobody plays then, so a try
 * is made up: what tosu would say through a pass, or through a fail, along with the keys and a pulse. */
import { HUD_PARTS, type HudPartId, type Rect } from "../lib/hud-layout";
import type { PartName, Parts } from "../lib/obs-parts";
import { STATE, type TosuNow } from "../lib/tosu";
import { hear, parts } from "./link";
import { live } from "./live";

export const DEMO_MD5 = "0".repeat(28) + "de30";
/** ms at which the last note is */
export const DEMO_LAST = 32_000;

export type Moment = "play" | "break" | "low" | "pass" | "fail";
type Kind = "pass" | "fail";
/** which try has it, and from when to when, in s */
const MOMENTS: Record<Moment, [try_: Kind, from: number, to: number]> = {
  play: ["pass", 5.5, 8], break: ["pass", 8.6, 12.2], low: ["pass", 17.4, 20.6], pass: ["pass", 29.5, 37.5], fail: ["fail", 12.6, 19.5],
};

/** What the editor has of the page in its frame. */
export interface Arranged {
  hear<Name extends PartName>(name: Name, said: Parts[Name]): void;
  /** on and on */
  play(): void;
  pause(): void;
  /** goes there, plays it, and stops */
  show(moment: Moment): void;
  readonly running: boolean;
  /** where the parts are, of 1 */
  places(): Partial<Record<HudPartId, Rect>>;
}
declare global {
  interface Window {
    arranged?: Arranged;
  }
}

// ── the try ──

const STEP = 0.05;
/** s in song select, s until the first note, and s at the end before it goes on */
const SELECT = 1;
const LEAD_IN = 1.2;
const END = 6;
const NOTES_A_SECOND = 16;
/** when a note's missed, s */
const MISSED: Record<Kind, number[]> = { pass: [10.5], fail: [7, 10.4, 12.1, 13.5, 14.6] };
const FAILS_AT = 15.6;

function healthAt(kind: Kind, s: number): number {
  if (kind === "fail") return 96 * Math.min(1, Math.max(0, (FAILS_AT - s) / 8));
  const dip = Math.max(0, 1 - ((s - 20.5) / 3.4) ** 2);
  return 98 - 84 * dip;
}
const gradeOf = (accuracy: number): string => [["S", 95], ["A", 90], ["B", 80], ["C", 70]].find(([, least]) => accuracy >= Number(least))?.[0].toString() ?? "D";

/** What tosu says `s` seconds from the first note on (before it's below 0); null once it's all over. */
export function madeUp(kind: Kind, s: number): TosuNow | null {
  const last = kind === "fail" ? FAILS_AT : DEMO_LAST / 1000;
  if (s > last + END) return null;
  const { title = "", artist = "", version = "", mode = 3 } = parts.map ?? {};
  const at = Math.max(0, Math.min(s, last));
  const missed = MISSED[kind].filter((when) => when <= at);
  const notes = (from: number, to: number): number => Math.floor(to * NOTES_A_SECOND) - Math.floor(from * NOTES_A_SECOND);
  // from one miss to the next, then up to now
  const combos = [...missed, at].map((to, i) => notes(missed[i - 1] ?? 0, to));
  const all = notes(0, at);
  const [n300, katu, n100, n50] = [0.12, 0.03, 0.012, 0.004].map((share) => Math.round(all * share));
  const accuracy = 99.4 - missed.length * 0.9 - at * 0.025;
  const failed = kind === "fail" && s >= last;
  const loading = s < -LEAD_IN;
  const done = kind === "pass" && s > last + 1;

  const play: TosuNow["play"] = {
    player: "", me: "", mods: "", modList: [], accuracy, failed, rank: gradeOf(accuracy), misses: missed.length, breaks: 0,
    score: all * 1950, pp: Math.max(0, all * 0.41 - missed.length * 8), combo: combos.at(-1)!, maxCombo: Math.max(...combos), health: failed ? 0 : healthAt(kind, at), hits: all,
    judges: { geki: all - n300 - katu - n100 - n50 - missed.length, n300, katu, n100, n50, miss: missed.length },
  };
  return {
    client: "lazer", md5: DEMO_MD5, beatmapId: 0, setId: 0, title, artist, version, mode, keys: mode === 3 ? 4 : null,
    firstObject: 0, lastObject: DEMO_LAST, mapCombo: notes(0, DEMO_LAST / 1000), inBreak: false, rate: 1, pitch: false,
    state: loading ? STATE.selectPlay : done ? STATE.resultScreen : STATE.play,
    // the menu's music, then silence before the first note, then the song
    live: loading ? 40_000 + s * 1000 : Math.round((failed ? last : Math.max(s, 0)) * 1000),
    paused: (s < 0 && !loading) || failed,
    play,
    results: done ? { scoreId: 1, rank: play.rank, accuracy, score: play.score, maxCombo: play.maxCombo, pp: play.pp } : null,
  };
}

// ── the keys and the pulse ──

/** D F J K, by their numbers on the keyboard */
const KEYS = { D: 32, F: 33, J: 36, K: 37 };

class Hand {
  private readonly held = new Map<number, number>();
  private readonly count: Record<string, number> = {};

  /** Lets go of some keys, and presses others. */
  move(ms: number): void {
    for (const [key, until] of this.held) if (ms >= until) this.held.delete(key);
    const free = Object.values(KEYS).filter((key) => !this.held.has(key));
    for (const key of free.filter(() => Math.random() < 0.13)) {
      const long = Math.random() < 0.1;
      this.held.set(key, ms + 50 + Math.random() * (long ? 600 : 50));
      this.count[key] = (this.count[key] ?? 0) + 1;
    }
    hear("keys", { down: [...this.held.keys()], count: { ...this.count } });
  }
}

// ── all of it ──

export function arrange(): void {
  const before = -SELECT - LEAD_IN;
  const hand = new Hand();
  let [kind, s, until]: [Kind, number, number] = ["pass", before, Infinity];
  let running = true;
  let bpm = 128;

  hear("keymap", { map: { "mania/4": Object.values(KEYS).map((key) => [key]) }, names: Object.fromEntries(Object.entries(KEYS).map(([name, key]) => [key, name])) });
  const beat = (): void => {
    bpm = Math.max(95, Math.min(175, bpm + (Math.random() - 0.45) * 6));
    hear("heart", { bpm: Math.round(bpm), contact: true, at: Date.now() });
  };
  beat();
  setInterval(beat, 1000);
  setInterval(() => {
    if (running) s += STEP;
    running &&= s < until;
    const now = madeUp(kind, s);
    if (!now) [kind, s] = ["pass", before];
    else live.take(now);
    if (live.begun && running) hand.move(performance.now());
  }, STEP * 1000);

  window.arranged = {
    hear,
    play() {
      until = Infinity;
      running = true;
    },
    pause() {
      running = false;
    },
    show(moment) {
      [kind, s, until] = MOMENTS[moment];
      // a new try, which is seen to begin
      live.take(null);
      live.take(madeUp(kind, -LEAD_IN - STEP));
      live.take(madeUp(kind, -STEP));
      running = true;
    },
    get running() {
      return running;
    },
    places: () => Object.fromEntries(HUD_PARTS.flatMap(({ id }) => {
      const { left, top, width, height } = document.querySelector(`[data-part="${id}"]`)?.getBoundingClientRect() ?? new DOMRect();
      return width ? [[id, { x: left / innerWidth, y: top / innerHeight, w: width / innerWidth, h: height / innerHeight }]] : [];
    })),
  };
}
