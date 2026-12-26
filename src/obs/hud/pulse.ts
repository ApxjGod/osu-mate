/* pulse.ts: one's heart rate, with a heart that beats as fast and the line of the last minute. It's in the overlay
 * twice, once for while a map is played and once for in between. */
import { icon } from "../../ui/icons";
import { heard, parts } from "../link";
import { fill, type MakePiece } from "./piece";

/** ms until nobody knows what it is now */
const OLD = 6000;
const KEPT = 60;
const [WIDTH, HEIGHT] = [120, 30];

/** The last of them as a line, from its lowest to its highest. */
function curve(rates: number[]): string {
  const low = Math.min(...rates) - 3;
  const high = Math.max(...rates) + 3;
  return rates.map((bpm, i) => `${i ? "L" : "M"}${((i / (KEPT - 1)) * WIDTH).toFixed(1)} ${(HEIGHT * (1 - (bpm - low) / (high - low))).toFixed(1)}`).join("");
}

export const pulse: MakePiece = (el) => {
  const { all, number, line } = fill<"all" | "number" | "line">(el, `
    <div class="pulse" data-is="all" hidden><i>${icon("heart-fill")}</i><b data-is="number"></b><span class="caption">bpm</span>
      <svg viewBox="0 0 ${WIDTH} ${HEIGHT}" preserveAspectRatio="none"><path data-is="line" /></svg></div>`);
  const rates: number[] = [];
  const show = (): void => {
    const { heart } = parts;
    // it's off the skin, or gone
    const known = !!heart && heart.bpm > 0 && heart.contact !== false && Date.now() - heart.at < OLD;
    all.hidden = !known;
    if (!known) return;
    const bpm = Math.round(heart.bpm);
    number.textContent = `${bpm}`;
    rates.push(bpm);
    if (rates.length > KEPT) rates.shift();
    line.setAttribute("d", curve(rates));
    all.style.setProperty("--beat", `${(60 / Math.max(30, Math.min(240, bpm))).toFixed(3)}s`);
  };
  heard.on("heart", show);
  setInterval(show, 1000);
  return {};
};
