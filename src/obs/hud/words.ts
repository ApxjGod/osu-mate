/* words.ts: what the live overlay says: the map and its stars, and at the end how it went. */
import { esc, fixed, pct, srColor, srInk } from "../../lib/format";
import { t } from "../../lib/i18n";
import type { FeelEvent } from "../../lib/vis/feel";
import { icon } from "../../ui/icons";
import { endWords, type Said } from "../lines";
import { arranging } from "../link";
import { news, starsAt } from "../shared";
import { fill, type MakePiece } from "./piece";

export const title: MakePiece = (el) => {
  const { name, about } = fill<"name" | "about">(el, `<b class="title" data-is="name"></b><span class="title-about" data-is="about"></span>`);
  return {
    draw({ map, now, tries }) {
      name.textContent = map?.title ?? now.title;
      about.textContent = [map?.version ?? now.version, t("Try {n}", { n: (tries?.count ?? 0) + 1 })].filter(Boolean).join(" · ");
    },
  };
};

const SPEEDS = ["DT", "NC", "HT", "DC"];
export const stars: MakePiece = (el) => {
  const { all } = fill<"all">(el, `<div class="stars" data-is="all"></div>`);
  const other = news();
  return {
    draw({ map, now }) {
      const rating = map && starsAt(map, now.rate);
      // "Classic" only means that the score's from osu!stable
      const mods = now.play.modList.filter((mod) => mod !== "CL");
      if (now.rate !== 1 && !mods.some((mod) => SPEEDS.includes(mod))) mods.push(`${fixed(now.rate, 2)}×`);
      if (!other(`${rating} ${mods.join()}`)) return;
      const chip = rating ? `<b class="rating" style="--c:${srColor(rating)};--ink:${srInk(rating)}">${icon("star")}${fixed(rating, 2)}</b>` : "";
      all.innerHTML = chip + mods.map((mod) => `<b class="mod">${esc(mod)}</b>`).join("");
    },
  };
};

const letters = (words: string): string => [...words].map((letter, i) => `<span style="--i:${i}">${letter === " " ? "&nbsp;" : esc(letter)}</span>`).join("");
const say = (said: Said | null): string => (said ? `<p class="said ${said.tone}">${icon(said.icon)}${esc(said.text)}</p>` : "");

function howItWent(event: FeelEvent): string | null {
  if (event.kind === "fc") return t("Full combo");
  if (event.kind === "pass") return t("Passed");
  if (event.kind !== "fail") return null;
  return event.progress === null ? t("Failed") : t("Failed at {at}", { at: pct(event.progress, 0) });
}

export const endLines: MakePiece = (el) => {
  const { how, what } = fill<"how" | "what">(el, `<b class="ending" data-is="how"></b><div data-is="what"></div>`);
  let told = false;
  const begin = (): void => {
    told = false;
    how.innerHTML = "";
    what.innerHTML = "";
    // there has to be something to take hold of
    el.classList.toggle("example", arranging);
    if (!arranging) return;
    how.innerHTML = letters(t("Full combo"));
    what.innerHTML = say({ text: t("New best, +{pp} pp", { pp: 14 }), icon: "star", tone: "accent" });
  };
  begin();
  return {
    begin,
    event(event) {
      const words = howItWent(event);
      if (!words) return;
      el.classList.remove("example");
      how.innerHTML = letters(words);
      what.innerHTML = "";
    },
    draw({ end, tries, best }) {
      if (told || !end?.final) return;
      told = true;
      const { left, right } = endWords({ ...end, tries, best });
      what.innerHTML = say(left) + say(right);
    },
  };
};
