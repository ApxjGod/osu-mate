/* catch-replay.ts: an osu!catch play, judged by osu!lazer's rules (MIT, ppy Pty Ltd): whatever comes
 * down is caught if the plate is under it right then. */
import { type CatchChart, FIELD, KINDS, plateWidth } from "../ui/catch/chart";
import { type Extra, GREAT, Judged, type Judgement, MISS, OK, type Result } from "./replay";
import { between, valueAt } from "./sorted";

const WORTH = 300;

/** An osu!catch play. */
export class CatchReplay extends Judged {
  /** droplets are Ok here, to count them apart from the fruits */
  readonly results: readonly Result[] = [GREAT, OK, MISS];
  override readonly names: Partial<Record<Result, string>> = { [GREAT]: "Fruits", [OK]: "Droplets", [MISS]: "Miss" };
  /** where doesn't have a too early or too late */
  readonly windows: readonly number[] = [];
  /** where the catcher was, for the playfield: time, x, whether it dashed */
  readonly frames: number[];
  /** of each object */
  readonly caught: Uint8Array;

  /** `frames`: time, x, y, buttons, again and again */
  constructor(chart: CatchChart, frames: ArrayLike<number>) {
    const count = Math.floor(frames.length / 4);
    const column = (at: number): number[] => Array.from({ length: count }, (_, i) => frames[i * 4 + at]);
    const [times, places, buttons] = [column(0), column(1), column(3)];
    const catcher = (t: number): number => (count ? Math.max(0, Math.min(FIELD.width, valueAt(places, between(times, t)))) : FIELD.width / 2);

    const reach = plateWidth(chart.catcherScale) / 2;
    const caught = Uint8Array.from(chart.objects, ({ x, time }) => +(Math.abs(x - catcher(time)) <= reach));
    const judgements: Judgement[] = [];
    const tiny: Extra[] = [];
    for (const [obj, got] of caught.entries()) {
      const { time, kind } = chart.objects[obj];
      if (kind === "tiny") tiny.push({ time, got: got * WORTH, of: WORTH });
      // bananas are a bonus: they count for the score only
      else if (kind !== "banana") judgements.push({ time, result: !got ? MISS : kind === "fruit" ? GREAT : OK, offset: NaN, col: KINDS.indexOf(kind), obj, tail: false });
    }
    super(judgements, { [GREAT]: WORTH, [OK]: WORTH }, tiny);
    this.frames = times.flatMap((time, i) => [time, places[i], Math.round(buttons[i]) & 1]);
    this.caught = caught;
  }
}
