/* numbers.ts: combo, health, accuracy, pp and the judgements, in the live overlay. */
import { fixed, pct } from "../../lib/format";
import { lang, t } from "../../lib/i18n";
import type { Judges } from "../../lib/tosu";
import { beatAt } from "../../lib/vis/beat";
import { icon } from "../../ui/icons";
import { newBest } from "../lines";
import { Digits } from "../digits";
import { news, rankNamed } from "../shared";
import { bump, fill, type MakePiece, move, percent, toward } from "./piece";

/** Its name, and next to that how it is by the best there was. */
const caption = (words: string): string => `<span class="caption">${words}<b class="than" data-is="than"></b></span>`;

/** Falls when it's lost, and turns into the rank at the end. */
export const combo: MakePiece = (el) => {
  const { whole, count, than, rank } = fill<"whole" | "count" | "than" | "rank">(el, `
    ${caption(t("Combo"))}
    <div class="combo" data-is="whole"><span data-is="count"></span><small>×</small><b class="combo-rank" data-is="rank"></b></div>`);
  const digits = new Digits();
  count.append(digits.el);

  function fall(lost: number, size: number): void {
    const piece = document.createElement("span");
    piece.className = "combo-lost";
    piece.textContent = `${lost}×`;
    const side = Math.random() < 0.5 ? -1 : 1;
    const falling = move(piece, { translate: ["0 0", `${side * 0.15}em ${0.5 + size / 2}em`], rotate: ["0deg", `${side * (3 + 8 * size)}deg`], opacity: [1, 0] }, { duration: 600 + 300 * size, easing: "cubic-bezier(.5, 0, .8, .4)" });
    if (!falling) return;
    whole.append(piece);
    falling.onfinish = () => piece.remove();
    const far = 0.05 + 0.1 * size;
    move(whole, { translate: [0, -1, 0.7, -0.4, 0.2, 0].map((share) => `${share * far}em 0`) }, { duration: 300 + 200 * size });
    move(digits.el, { opacity: [0, 1], translate: ["0 .2em", "0 0"] }, { duration: 350, delay: 200, fill: "backwards" });
  }
  return {
    begin: () => {
      digits.show(0, false);
      rank.textContent = "";
    },
    event(event, feel) {
      if (event.kind === "break") {
        digits.show(feel.combo, false);
        fall(event.lost, event.size);
      }
      if (event.kind === "miss" && !feel.events.some(({ kind }) => kind === "break")) move(digits.el, { opacity: [1, 0.3, 0.9, 0.5, 1] }, { duration: 200 });
      if (event.kind === "milestone") bump(whole, event.big ? 1.14 : 1.08);
      if (event.kind === "pass" || event.kind === "fc") {
        const { label, color } = rankNamed(event.rank) ?? { label: "", color: "" };
        rank.textContent = label;
        rank.style.color = color;
      }
    },
    draw({ feel }) {
      digits.show(feel.combo);
      than.textContent = feel.maxCombo > feel.combo ? t("Best {n}×", { n: feel.maxCombo.toLocaleString(lang) }) : "";
    },
  };
};

/** What was just lost stays there a moment, paler. */
export const health: MakePiece = (el) => {
  const { bar, left, lost } = fill<"bar" | "left" | "lost">(el, `<div class="health" data-is="bar"><i data-is="lost"></i><i data-is="left"></i></div>`);
  let [shown, slow] = [1, 1];
  const beat = news();
  return {
    begin: () => void ([shown, slow] = [1, 1]),
    draw({ feel, dt, end, map, at }) {
      const now = end?.kind === "fail" ? 0 : feel.health ?? 1;
      shown = toward(shown, now, dt, 0.08);
      slow = Math.max(shown, toward(slow, shown, dt, 0.6));
      left.style.scale = `${shown.toFixed(4)} 1`;
      lost.style.scale = `${slow.toFixed(4)} 1`;
      // it beats with the song when there's little left
      const key = beatAt(map?.beats ?? [], at)?.key;
      if (key !== undefined && beat(`${key}`) && feel.danger > 0.3) move(bar, { scale: ["1 1.8", "1 1"], filter: ["brightness(1.7)", "none"] }, { duration: 280, easing: "ease-out" });
    },
  };
};

/** Next to it, how much more or less it is than in the best play. */
export const accuracy: MakePiece = (el) => {
  const { number, than } = fill<"number" | "than">(el, `${caption(t("Accuracy"))}<b class="big" data-is="number"></b>`);
  let shown = 1;
  return {
    begin: () => void (shown = 1),
    draw({ feel, best, dt }) {
      shown = toward(shown, feel.accuracy, dt, 0.06);
      const [, whole, rest] = /^(\d+)(.*)$/.exec(pct(shown))!;
      number.innerHTML = `${whole}<small>${rest}</small>`;
      const more = best ? (shown - best.accuracy) * 100 : 0;
      than.hidden = Math.abs(more) < 0.005;
      than.className = `than ${more > 0 ? "more" : "less"}`;
      than.innerHTML = `${icon("star")}${more > 0 ? "+" : "−"}${fixed(Math.abs(more), 2)}`;
    },
  };
};

export const ppNow: MakePiece = (el) => {
  const { number, than } = fill<"number" | "than">(el, `${caption("pp")}<b class="big less" data-is="number"></b>`);
  let shown = 0;
  return {
    begin: () => void (shown = 0),
    draw({ feel, best, dt, now }) {
      shown = toward(shown, feel.pp ?? 0, dt, 0.1);
      number.textContent = feel.pp === null ? "?" : `${Math.round(shown)}`;
      than.hidden = !best?.pp;
      if (!best?.pp) return;
      than.innerHTML = `${icon("star")}${Math.round(best.pp)}`;
      than.classList.toggle("more", newBest({ pp: feel.pp, score: now.play.score }, best));
    },
  };
};

type Judge = [name: keyof Judges, label: string];
const [GREAT, OK, MEH, MISS]: Judge[] = [["n300", "300"], ["n100", "100"], ["n50", "50"], ["miss", t("Miss")]];
/** by ruleset, the best first */
const JUDGES: Judge[][] = [
  [GREAT, OK, MEH, MISS], [GREAT, OK, MISS], [GREAT, OK, MEH, MISS],
  [["geki", t("Max")], GREAT, ["katu", "200"], OK, MEH, MISS],
];
/** Each with a bar that says how many of them all it is. */
export const judgements: MakePiece = (el) => {
  const { all } = fill<"all">(el, `<div class="judges" data-is="all"></div>`);
  const other = news();
  let rows: { name: keyof Judges; row: HTMLElement; number: HTMLElement; count: number }[] = [];
  return {
    draw({ now }) {
      const names = JUDGES[now.mode] ?? JUDGES[0];
      if (other(`${now.mode}`)) {
        all.innerHTML = names.map(([name, label]) => `<div class="judge ${name}"><span>${label}</span><i></i><b>0</b></div>`).join("");
        rows = names.map(([name], i) => ({ name, row: all.children[i] as HTMLElement, number: all.children[i].querySelector("b")!, count: 0 }));
      }
      for (const one of rows) {
        const count = now.play.judges[one.name];
        one.row.style.setProperty("--share", percent(count / Math.max(1, now.play.hits)));
        if (one.count === count) continue;
        if (one.name === "miss" && count > one.count) bump(one.number, 1.35);
        one.count = count;
        one.number.textContent = `${count}`;
        one.row.classList.toggle("some", count > 0);
      }
    },
  };
};
