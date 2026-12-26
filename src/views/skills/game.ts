/* game.ts: what the Skills page has to know about a game, so that it can show osu!standard's skills and osu!mania's in
 * the same way. standard.ts and mania.ts are the two there are. */
import type { ComparedPlayer, CompareProgress } from "../../lib/compare";
import type { Goal } from "../../lib/goals";
import type { PatternName } from "../../lib/types";
import type { MenuEntry } from "../../ui/controls";
import type { GoalPreset } from "../goal-dialog";
import type { Row } from "./rows";

/** A skill, or all of them together as the first one. */
export interface SkillLine {
  id: string;
  name: string;
  /** what it means */
  about: string;
  /** over its plays */
  playsTitle: string;
  /** null if nothing shows it */
  value: number | null;
  /** 90 days ago, if it can be compared */
  before: number | null;
  /** the target of the player's goal */
  goal: number | null;
  /** short words about what's behind it */
  notes: { text: string; tip?: string; warn?: boolean }[];
  /** there's too little to be sure */
  guess?: boolean;
  plays(): Row[];
  them?: { value: number | null; note: string; plays(): Row[] };
}

export interface Trend {
  date: number;
  /** in the order of the lines */
  values: number[];
}
export interface Sheet {
  facts: string[];
  lines: SkillLine[];
  /** who's compared */
  them?: string;
  trend(): Trend[];
}
/** Why there's none. */
export interface Nothing {
  title: string;
  about: string;
}

export type Comparing =
  | { status: "loading"; name: string; progress: CompareProgress | null }
  | { status: "error"; name: string; error: string }
  | { status: "ready"; name: string; player: ComparedPlayer; facts: string[] };

export interface Game {
  readonly name: string;
  /** null while it's worked out */
  sheet(): Sheet | Nothing | null;
  /** numbers of keys to choose from */
  keys?(): { all: number[]; now: number } | null;
  pickKeys?(keys: number): void;

  comparing(): Comparing | null;
  compare(name: string): void;
  endCompare(): void;

  /** Its goals, not the other game's. */
  owns(goal: Goal): boolean;
  goalNow(goal: Goal): number | null;
  /** For a new one: on a skill (null if there can't be one), or on whatever is the weakest. */
  goalPreset(line?: string): GoalPreset | null;

  practiceHtml(): string;
  /** what else there is, at the end of the page; HTML */
  moreHtml(): string;
  /** A click on something with this data-do. */
  act(what: string, el: HTMLElement): void;
  /** More for the menu of a map that's in the library, and how it's practised. */
  menu?(map: number, row: HTMLElement): { extra: MenuEntry[]; practice?: { rate?: number; pattern?: PatternName } };
  /** Something it's worked out of has changed. */
  forget(why: "history" | "library" | "source"): void;
}

export const THEN = 90 * 86_400_000;
