/* progress.ts: the line that fills as the map goes on. On it is where the tries before ended, the place where most
 * of them did, and the furthest one, which this try may get past. */
import { t } from "../../lib/i18n";
import type { ObsTries } from "../../lib/obs-parts";
import { icon } from "../../ui/icons";
import { endedThere } from "../lines";
import { news } from "../shared";
import { bump, fill, type MakePiece, percent, type Play } from "./piece";

/** ms before the hard place at which it lights up */
const AHEAD = 6000;
/** seconds for which it says that it's never been this far */
const FURTHER_FOR = 4.5;

type Spot = "" | "near" | "in" | "through" | "failed";
function spotNow({ tries, at, end }: Play): Spot {
  const { spot = null } = tries ?? {};
  if (!spot) return "";
  if (end?.kind === "fail" && endedThere(spot, end.at)) return "failed";
  if (at > spot.b) return "through";
  if (at >= spot.a) return "in";
  return at >= spot.a - AHEAD ? "near" : "";
}
/** The furthest try, unless one got to the end. */
const furthestOf = (tries: ObsTries | null): number | null => (tries?.count && tries.furthest !== null && tries.furthest < 1 ? tries.furthest : null);

export const progressLine: MakePiece = (el) => {
  const { line, ends, spot, stops, furthest, further } = fill<"line" | "ends" | "spot" | "stops" | "furthest" | "further">(el, `
    <div class="line" data-is="line">
      <i class="line-done"></i><i class="line-head"></i>
      <span data-is="ends"></span>
      <span class="line-spot" data-is="spot"><b>${icon("flag")}${icon("check")}<span data-is="stops"></span></b></span>
      <i class="line-furthest" data-is="furthest"></i>
      <b class="line-further" data-is="further">${t("Further than ever")}</b>
    </div>`);
  const other = news();
  let since = Infinity;

  function mark({ tries, now }: Play): void {
    const first = now.firstObject ?? 0;
    const length = (now.lastObject ?? 0) - first;
    if (!other(`${tries?.md5} ${tries?.count} ${length}`)) return;
    ends.innerHTML = (tries?.ends ?? []).map((end) => `<i style="left:${percent(end)}"></i>`).join("");
    const hard = length > 0 ? tries?.spot : null;
    spot.hidden = !hard;
    if (hard) {
      spot.style.left = percent((hard.a - first) / length);
      spot.style.width = percent(Math.max(0.004, (hard.b - hard.a) / length));
      stops.textContent = `${hard.stops}`;
    }
    const far = furthestOf(tries);
    furthest.hidden = far === null;
    furthest.style.left = percent(far ?? 1);
    line.style.setProperty("--known", percent(far ?? 1));
  }

  return {
    begin() {
      other("");
      since = Infinity;
      spot.dataset.now = "";
      line.classList.remove("further");
    },
    draw(play) {
      mark(play);
      const { end, dt } = play;
      const through = end && end.kind !== "fail" ? 1 : play.progress ?? 0;
      line.style.setProperty("--done", percent(through));

      const far = furthestOf(play.tries);
      if (since === Infinity && !end && far !== null && through > far) since = 0;
      since += dt;
      line.classList.toggle("further", since < FURTHER_FOR);
      furthest.classList.toggle("passed", since < Infinity);
      further.classList.toggle("right", through < 0.2);

      const [before, state] = [spot.dataset.now, spotNow(play)];
      if (before === state) return;
      spot.dataset.now = state;
      if (state === "failed") stops.textContent = `${play.tries!.spot!.stops + 1}`;
      if (state !== "in") bump(stops.parentElement!, 1.25);
    },
  };
};
