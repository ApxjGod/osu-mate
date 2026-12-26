/* mods.ts: osu!'s mods on the playfield: which there are in each ruleset, which exclude each other,
 * and what a difficulty's numbers are with them. Speed isn't one of them, that's the player's. */
import { t } from "./i18n";

/** in the order osu!lazer lists them */
export const MOD_ORDER = ["EZ", "HR", "HD", "FI", "FL", "MR"] as const;
export type Mod = (typeof MOD_ORDER)[number];
export const MOD_NAMES: Record<Mod, string> = { EZ: "Easy", HR: "Hard Rock", HD: "Hidden", FI: "Fade In", FL: "Flashlight", MR: "Mirror" };

type PerRuleset<T> = readonly [osu: T, taiko: T, catch_: T, mania: T];
const [OSU, TAIKO, CATCH, MANIA] = [0, 1, 2, 3];

/** What each does in each ruleset; those without words aren't there. */
const EFFECTS: Record<Mod, PerRuleset<string | null>> = {
  EZ: [t("CS, AR, OD and HP halved"), t("Slower scroll, OD and HP halved"), t("CS, AR, OD and HP halved"), t("Wider hit windows, HP halved")],
  HR: [
    t("CS times 1.3, the other settings times 1.4, and upside down"), t("Faster scroll, OD and HP ×1.4"),
    t("CS times 1.3, the other settings times 1.4, and wider jumps between fruits"), t("Tighter hit windows, HP ×1.4"),
  ],
  HD: [t("No approach circles, objects fade out"), t("Notes fade out on their way"), t("Fruits fade out as they fall"), t("Notes vanish on their way down, sooner with a high combo")],
  FI: [null, null, null, t("Notes only show up late, even later with a high combo")],
  FL: [
    t("You only see what's near the cursor, less with a high combo"), t("You only see what's near the target, less with a high combo"),
    t("You only see what's near the catcher, less with a high combo"), t("Only a band across the middle"),
  ],
  MR: [t("Flipped left to right"), null, t("Fruits flipped left to right"), t("Columns flipped")],
};
export const modEffect = (mod: Mod, mode: number): string => EFFECTS[mod][mode] ?? "";
export const modsFor = (mode: number): Mod[] => MOD_ORDER.filter((mod) => EFFECTS[mod][mode]);

/** Of each of these only one can be on. */
const ONE_OF: PerRuleset<Mod[][]> = [
  [["EZ", "HR"], ["HR", "MR"]],
  [["EZ", "HR"]],
  [["EZ", "HR"]],
  [["EZ", "HR"], ["HD", "FI", "FL"]],
];
const together = (a: Mod, b: Mod, mode: number): boolean => a === b || !ONE_OF[mode]?.some((group) => group.includes(a) && group.includes(b));

/** What of the chosen ones is on in a ruleset. If two exclude each other it's the first of them. */
export function activeMods(chosen: readonly Mod[], mode: number): Mod[] {
  const on: Mod[] = [];
  for (const mod of modsFor(mode)) if (chosen.includes(mod) && on.every((other) => together(mod, other, mode))) on.push(mod);
  return on;
}

/** The chosen ones after pressing one: off if it was on, else on without those it excludes. */
export function toggleMod(chosen: readonly Mod[], pressed: Mod, mode: number): Mod[] {
  const was = chosen.includes(pressed);
  return MOD_ORDER.filter((mod) => (mod === pressed ? !was : chosen.includes(mod) && (was || together(mod, pressed, mode))));
}

/** The mods after which the chart itself is another one; Rust makes it (src-tauri/src/mods.rs). */
export interface ChartMods {
  easy: boolean;
  hardRock: boolean;
  mirror: boolean;
}
export function chartMods(chosen: readonly Mod[], mode: number): ChartMods {
  const on = activeMods(chosen, mode);
  const sizes = mode !== MANIA;
  return { easy: sizes && on.includes("EZ"), hardRock: sizes && on.includes("HR"), mirror: on.includes("MR") };
}
export const chartModsKey = ({ easy, hardRock, mirror }: ChartMods): string => [easy && "EZ", hardRock && "HR", mirror && "MR"].filter(Boolean).join("");

/** Whether the star rating without mods is still right with them. */
export const starsKnown = (chosen: readonly Mod[], mode: number): boolean => mode === MANIA || !activeMods(chosen, mode).some((mod) => mod !== "MR");

export interface Difficulty {
  cs: number;
  ar: number;
  od: number;
  hp: number;
}

/** ms at 0, at 5 and at 10: how long before its time an object appears, and how far off a hit is still a great one */
type Times = readonly [number, number, number];
const APPROACH: Times = [1800, 1200, 450];
const GREAT: Partial<Record<number, Times>> = { [OSU]: [80, 50, 20], [TAIKO]: [50, 35, 20] };

/** What a number becomes when everything goes faster: its time gets shorter, and that's another number. */
function faster(value: number, [easy, middle, hard]: Times, rate: number): number {
  const time = (value > 5 ? middle + ((hard - middle) * (value - 5)) / 5 : middle + ((easy - middle) * (5 - value)) / 5) / rate;
  return time < middle ? 5 + (5 * (middle - time)) / (middle - hard) : 5 - (5 * (time - middle)) / (easy - middle);
}

/** The numbers with mods and at a speed, as osu!lazer's song select shows them. */
export function adjustDifficulty(plain: Difficulty, chosen: readonly Mod[], mode: number, rate = 1): Difficulty {
  const on = activeMods(chosen, mode);
  // osu!lazer calculates with single precision there, which shows in the last digit
  const { fround } = Math;
  const change = (value: number, factor: number): number =>
    on.includes("HR") ? Math.min(10, fround(fround(value) * fround(factor))) : on.includes("EZ") ? fround(value) / 2 : value;
  const sized = mode === OSU || mode === CATCH;
  const now: Difficulty = {
    cs: sized ? change(plain.cs, 1.3) : plain.cs,
    ar: sized ? change(plain.ar, 1.4) : plain.ar,
    od: mode === MANIA ? plain.od : change(plain.od, 1.4),
    hp: change(plain.hp, 1.4),
  };
  if (rate === 1) return now;
  const great = GREAT[mode];
  return { ...now, ar: sized ? faster(now.ar, APPROACH, rate) : now.ar, od: great ? faster(now.od, great, rate) : now.od };
}
