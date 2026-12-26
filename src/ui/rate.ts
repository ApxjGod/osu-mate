/* rate.ts: how fast the song plays: a button for each mod that changes it, steps in between, and whether the
 * pitch goes along. */
import { fixed } from "../lib/format";
import { t } from "../lib/i18n";
import { player, RATE_MAX, RATE_MIN, RATE_STEP } from "../player";
import { icon } from "./icons";

/** A speed's name, and what the button says about it; both are others if the pitch goes along. */
const SPEEDS = [
  { rate: 0.75, plain: ["HT", t("Half Time · {rate}×", { rate: fixed(0.75, 2) })], pitched: ["DC", t("Daycore · {rate}×", { rate: fixed(0.75, 2) })] },
  { rate: 1, plain: ["1×", t("Normal speed")], pitched: ["1×", t("Normal speed")] },
  { rate: 1.5, plain: ["DT", t("Double Time · {rate}×", { rate: fixed(1.5, 1) })], pitched: ["NC", t("Nightcore · {rate}×", { rate: fixed(1.5, 1) })] },
];

const stepButton = (by: 1 | -1, name: string): string =>
  `<button class="icon-btn sm" type="button" data-rate-step="${by}" data-tip="${name}" aria-label="${name}">${icon(by > 0 ? "plus" : "minus")}</button>`;

export const rateControlHtml = (): string => `
  <div class="seg-pill rate-presets" role="group" aria-label="${t("Rate")}">
    ${SPEEDS.map(({ rate }) => `<button type="button" data-rate="${rate}"></button>`).join("")}
  </div>
  <div class="rate-step">${stepButton(-1, t("Slower"))}<span class="rate-val num"></span>${stepButton(1, t("Faster"))}</div>
  <button class="chip-toggle rate-pitch" type="button" data-pitch data-tip="${t("Faster also sounds higher and slower lower, as with Nightcore and Daycore")}">
    ${icon("music")}<span>${t("Pitch")}</span>
  </button>`;

/** Shows how it is now. */
export function syncRateControl(root: ParentNode): void {
  const { rate, pitch } = player;
  const each = (what: string, show: (button: HTMLButtonElement) => void): void => root.querySelectorAll<HTMLButtonElement>(what).forEach(show);
  each("[data-rate]", (button) => {
    const speed = SPEEDS.find((one) => String(one.rate) === button.dataset.rate)!;
    [button.textContent, button.dataset.tip] = speed[pitch ? "pitched" : "plain"];
    button.classList.toggle("active", speed.rate === rate);
  });
  each("[data-pitch]", (button) => {
    button.classList.toggle("active", pitch);
    button.setAttribute("aria-pressed", `${pitch}`);
  });
  each("[data-rate-step]", (button) => (button.disabled = button.dataset.rateStep === "1" ? rate >= RATE_MAX : rate <= RATE_MIN));
  root.querySelectorAll(".rate-val").forEach((value) => (value.textContent = `${fixed(rate, 2)}×`));
}

/** Does what a click in there asks for. False if it was somewhere else. */
export function rateClick(target: Element): boolean {
  const { rate, rateStep, pitch } = target.closest<HTMLElement>("[data-rate], [data-rate-step], [data-pitch]")?.dataset ?? {};
  if (rate) player.setRate(Number(rate));
  else if (rateStep) player.setRate(player.rate + Number(rateStep) * RATE_STEP);
  else if (pitch !== undefined) player.setPitch(!player.pitch);
  else return false;
  return true;
}

/** A map's stars at this speed. `table` has them for every step of it. */
export const starsAtRate = (stars: number, table: number[]): number | undefined => (player.rate === 1 ? stars : table[Math.round((player.rate - RATE_MIN) / RATE_STEP)]);
