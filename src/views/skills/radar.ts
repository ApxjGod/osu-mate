/* radar.ts: the skills around a circle: now, and 90 days ago or somebody else's, with the player's goals. The middle
 * isn't 0 but a bit less than the lowest one, or all would look the same. */
import { esc, fixed } from "../../lib/format";
import { t } from "../../lib/i18n";
import type { SkillLine } from "./game";

/** px of the drawing */
const RADIUS = 100;

/** Where the scale begins and ends, and how far apart its rings are. */
export function ringsFor(values: readonly number[]): { from: number; to: number; step: number } {
  const [least, most] = values.length ? [Math.min(...values), Math.max(...values)] : [0, 10];
  const rough = Math.max(0.01, (most - least) / 5);
  const size = 10 ** Math.floor(Math.log10(rough) + 1e-9);
  const step = [1, 2, 5, 10].find((nice) => nice * size >= rough * (1 - 1e-9))! * size;
  const from = Math.max(0, Math.floor(least / step - 1 + 1e-9) * step);
  return { from, to: Math.max(from + step, Math.ceil(most / step + 0.25 - 1e-9) * step), step };
}

export function radarHtml(skills: SkillLine[], chosen: string, them?: string): string {
  const other = (skill: SkillLine): number | null => (them === undefined ? skill.before : skill.them?.value ?? null);
  const { from, to, step } = ringsFor(skills.flatMap((skill) => [skill.value, other(skill), skill.goal]).filter((value) => value !== null));
  const point = (i: number, value: number | null, by = 1): [number, number] => {
    const angle = (i / skills.length - 0.25) * 2 * Math.PI;
    const far = value === null ? 0 : (RADIUS * by * Math.max(0, value - from)) / (to - from);
    return [Math.cos(angle) * far, Math.sin(angle) * far];
  };
  const at = ([x, y]: [number, number]): string => `${x.toFixed(1)} ${y.toFixed(1)}`;
  const shape = (name: string, value: (skill: SkillLine) => number | null): string => `<path class="${name}" d="M${skills.map((skill, i) => at(point(i, value(skill)))).join("L")}Z"/>`;
  const digits = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
  const rings = Array.from({ length: Math.round((to - from) / step) }, (_, i) => from + (i + 1) * step)
    .map((value) => `${shape("ring", () => value)}<text class="scale" x="4" y="${(point(0, value)[1] + 3).toFixed(1)}">${fixed(value, digits)}</text>`);

  const changed = them !== undefined || skills.some((skill) => skill.before !== null && skill.before !== skill.value);
  const names = skills.map((skill, i) => {
    const [x, y] = point(i, to, 1.17);
    const side = Math.abs(x) < 1 ? "middle" : x > 0 ? "start" : "end";
    const value = (of: number | null): string => (of === null ? "–" : fixed(of, 2));
    return `
      <g class="axis${skill.id === chosen ? " chosen" : ""}" data-line="${esc(skill.id)}">
        <path class="spoke" d="M0 0L${at(point(i, to))}"/>
        <text x="${x.toFixed(1)}" y="${(y + (y < -1 ? -4 : y > 1 ? 14 : 4)).toFixed(1)}" text-anchor="${side}">${esc(skill.name)}<tspan class="value" x="${x.toFixed(1)}" dy="13">${value(skill.value)}</tspan>${them === undefined ? "" : `<tspan class="theirs"> · ${value(other(skill))}</tspan>`}</text>
      </g>`;
  });
  const marks = skills.map((skill, i) => {
    const dot = skill.value === null ? "" : `<circle class="${skill.guess ? "guess" : ""}${skill.id === chosen ? " chosen" : ""}" r="${skill.id === chosen ? 5 : 3.4}" cx="${point(i, skill.value)[0].toFixed(1)}" cy="${point(i, skill.value)[1].toFixed(1)}"/>`;
    const goal = skill.goal === null ? "" : `<path class="goal" d="M${at(point(i, skill.goal))}m0-4.5l4.5 4.5l-4.5 4.5l-4.5-4.5z"><title>${t("Goal: {value}", { value: fixed(skill.goal, 2) })}</title></path>`;
    return dot + goal;
  });
  const key = (name: string, text: string): string => `<span class="${name}">${text}</span>`;
  return `
    <svg class="radar" viewBox="-195 -140 390 290" role="img" aria-label="${t("Skill per skillset")}">${rings.join("")}${names.join("")}${changed ? shape(them === undefined ? "then" : "them", other) : ""}${shape("now", (skill) => skill.value)}${marks.join("")}</svg>
    <p class="radar-key">${key("now", them === undefined ? t("Now") : t("You"))}${them !== undefined ? key("them", esc(them)) : changed ? key("then", t("90 days ago")) : ""}${skills.some(({ goal }) => goal !== null) ? key("goal", t("Goal")) : ""}</p>`;
}
