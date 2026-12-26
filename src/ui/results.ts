/* results.ts: how a result is shown, in osu!lazer's words and colours. */
import type { Result } from "../lib/replay";

export interface ResultLook {
  name: string;
  colour: string;
}

export const RESULT_LOOK: Record<Result, ResultLook> = {
  0: { name: "Perfect", colour: "#99eeff" },
  1: { name: "Great", colour: "#66ccff" },
  2: { name: "Good", colour: "#b3d944" },
  3: { name: "Ok", colour: "#88b300" },
  4: { name: "Meh", colour: "#ffcc22" },
  5: { name: "Miss", colour: "#ed1121" },
};
