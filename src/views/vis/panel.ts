/* panel.ts: the visualizer's settings. Each change is seen and kept at once. */
import { esc } from "../../lib/format";
import { t } from "../../lib/i18n";
import { DEFAULT_PREFS, setPrefs } from "../../lib/store";
import { follow } from "../../lib/tosu-follow";
import type { VisPrefs } from "../../lib/types";
import { attachSegIndicator, updateRange } from "../../ui/controls";
import { icon } from "../../ui/icons";
import { setVis, visPrefs } from "./host";
import { PAIRS, STYLES } from "./visualizer";

type Keys<Kind> = { [Key in keyof VisPrefs]-?: VisPrefs[Key] extends Kind | undefined ? Key : never }[keyof VisPrefs];

interface Range {
  key: Keys<number>;
  name: string;
  from: number;
  to: number;
  /** what one step on the slider is worth */
  each: number;
  ends?: [string, string];
  shown?: (value: number) => string;
}
interface Choice {
  key: "colors" | "flashes" | "background";
  name: string;
  of: Record<string, string>;
}
interface Switch {
  key: Keys<boolean>;
  name: string;
  about?: string;
}
type Row = Range | Choice | Switch;

const orOff = (value: number): string => (value ? String(value) : t("Off"));
const SECTIONS: { name: string; rows: Row[] }[] = [
  {
    name: t("Colours"),
    rows: [{ key: "colors", name: t("Colours"), of: { cover: t("From the cover"), accent: t("Accent"), own: t("Your own") } }],
  },
  {
    name: t("Movement"),
    rows: [
      { key: "reaction", name: t("Reaction"), from: 0, to: 100, each: 0.01, ends: [t("Smooth"), t("Fast")] },
      { key: "sensitivity", name: t("Sensitivity"), from: 0, to: 100, each: 0.01, ends: [t("Calm"), t("Strong")] },
      { key: "pulse", name: t("Beat pulse"), from: 0, to: 100, each: 0.01, ends: [t("Off"), t("Strong")], shown: orOff },
      { key: "bars", name: t("Bars"), from: 24, to: 128, each: 1, ends: [t("Fewer"), t("More")] },
      { key: "offset", name: t("Beat offset"), from: -100, to: 100, each: 1, ends: [t("Earlier"), t("Later")], shown: (ms) => `${ms > 0 ? "+" : ""}${ms} ms` },
      { key: "flashes", name: t("Flashes in kiai"), of: { off: t("Off"), soft: t("Soft"), full: t("Full") } },
      { key: "kiai", name: t("Kiai effects"), about: t("More light and movement while the map has kiai") },
      { key: "mirror", name: t("Mirrored"), about: t("Bass in the middle, highs to both sides") },
    ],
  },
  {
    name: t("Background"),
    rows: [
      { key: "background", name: t("Background"), of: { blur: t("Blurred"), art: t("Cover"), black: t("Black") } },
      { key: "blur", name: t("Blur"), from: 0, to: 100, each: 0.01, ends: [t("Sharp"), t("Soft")], shown: orOff },
      { key: "dim", name: t("Dim the background"), from: 0, to: 90, each: 0.01, shown: (value) => `${value} %` },
      { key: "video", name: t("Video"), about: t("Shows the video instead of the cover if the map has one") },
      { key: "storyboard", name: t("Storyboard"), about: t("Shows the storyboard instead of the cover if the map has one") },
      { key: "title", name: t("Title") },
    ],
  },
];
const PLAY: Switch[] = [
  { key: "react", name: t("Reacts to your play"), about: t("Reacts to misses, lost combos, low health and the end") },
  { key: "stats", name: t("Live numbers"), about: t("Combo, accuracy and pp while you play") },
];
const SHUFFLE: Switch = { key: "shuffle", name: t("Another style for every song") };

const toggle = (name: string, about: string, input: string): string => `<label class="vp-switch"><span><b>${name}</b>${about}</span><input type="checkbox" role="switch" ${input}/></label>`;
const switchHtml = ({ key, name, about }: Switch): string => toggle(name, about ? `<i>${about}</i>` : "", `data-switch="${key}"`);

const rangeHtml = ({ key, name, from, to, ends }: Range): string => `
  <div class="vp-row vp-range">
    <label for="vp-${key}">${name}<output class="num" for="vp-${key}"></output></label>
    <input type="range" id="vp-${key}" min="${from}" max="${to}" data-range="${key}">
    ${ends ? `<div class="vp-ends"><span>${ends[0]}</span><span>${ends[1]}</span></div>` : ""}
  </div>`;

const swatches = `
  <div class="vp-swatches" hidden>
    ${PAIRS.map(({ a, b, name }, i) => `<button type="button" class="vp-swatch" data-own="${i}" aria-label="${name}" data-tip="${name}" style="--a:${a};--b:${b}"></button>`).join("")}
    <span class="vp-pair" data-tip="${t("Two colours of your own")}">
      <input type="color" data-pair="a" aria-label="${t("First colour")}"><input type="color" data-pair="b" aria-label="${t("Second colour")}">
    </span>
  </div>`;
const choiceHtml = ({ key, name, of }: Choice, section: string): string => `
  <div class="vp-row">
    ${name === section ? "" : `<span>${name}</span>`}
    <div class="seg-pill vp-seg" data-choice="${key}" role="group" aria-label="${name}">
      ${Object.entries(of).map(([value, label]) => `<button type="button" data-value="${value}">${label}</button>`).join("")}
    </div>
    ${key === "colors" ? swatches : ""}
  </div>`;

const rowHtml = (row: Row, section: string): string => ("of" in row ? choiceHtml(row, section) : "from" in row ? rangeHtml(row) : switchHtml(row));

export const panelHtml = (): string => `
  <header class="vp-head">
    <b>${t("Visualizer")}</b>
    <button class="icon-btn sm vp-reset" type="button" data-tip="${t("Reset to defaults")}" aria-label="${t("Reset to defaults")}">${icon("refresh")}</button>
    <button class="icon-btn sm vp-close" type="button" aria-label="${t("Close")}">${icon("x")}</button>
  </header>
  <section>
    <div class="vp-styles" role="group" aria-label="${t("Style")}">
      ${STYLES.map(({ id, name }) => `<button type="button" data-style="${id}"><i class="vp-look" data-look="${id}"></i>${name}</button>`).join("")}
    </div>
    ${switchHtml(SHUFFLE)}
  </section>
  <section class="vp-play">
    ${toggle(t("Follow osu!"), `<i class="vp-status"></i>`, "data-follow")}
    ${PLAY.map(switchHtml).join("")}
  </section>
  ${SECTIONS.map(({ name, rows }) => `<section><h3>${name}</h3>${rows.map((row) => rowHtml(row, name)).join("")}</section>`).join("")}`;

const RANGES = SECTIONS.flatMap(({ rows }) => rows.filter((row): row is Range => "from" in row));

function statusText(): string {
  const { status } = follow;
  switch (status.kind) {
    case "off":
      return t("Follows what you do in osu!, with the help of tosu");
    case "connecting":
      return t("Waiting for tosu (tosu.app) to run");
    case "waiting":
      return t("tosu is there, osu! has no song yet");
    case "following":
      return esc(status.title);
    case "missing":
      return `${t("Not in your library")}: ${esc(status.title)}`;
  }
}

/** Makes the panel work. What comes back shows the settings as they are now. */
export function bindPanel(panel: HTMLElement, changed: () => void): () => void {
  const all = <El extends HTMLElement>(what: string): El[] => [...panel.querySelectorAll<El>(what)];
  const change = (to: Partial<VisPrefs>): void => {
    setVis(to);
    show();
    changed();
  };

  const show = (): void => {
    const prefs = visPrefs();
    const press = (button: HTMLElement, on: boolean): void => {
      button.classList.toggle("active", on);
      button.setAttribute("aria-pressed", String(on));
    };
    for (const button of all("[data-style]")) press(button, button.dataset.style === prefs.style);
    for (const group of all("[data-choice]")) for (const button of group.querySelectorAll<HTMLElement>("button")) press(button, button.dataset.value === prefs[group.dataset.choice as Choice["key"]]);
    for (const input of all<HTMLInputElement>("[data-switch]")) input.checked = !!prefs[input.dataset.switch as Switch["key"]];
    for (const { key, each, shown = String } of RANGES) {
      const input = panel.querySelector<HTMLInputElement>(`#vp-${key}`)!;
      const value = Math.round((prefs[key] ?? 0) / each);
      input.value = String(value);
      input.disabled = key === "blur" && prefs.background !== "blur";
      updateRange(input);
      panel.querySelector(`output[for="vp-${key}"]`)!.textContent = shown(value);
    }
    panel.querySelector<HTMLElement>(".vp-swatches")!.hidden = prefs.colors !== "own";
    for (const button of all("[data-own]")) button.classList.toggle("on", Number(button.dataset.own) === prefs.own);
    panel.querySelector(".vp-pair")!.classList.toggle("on", prefs.own < 0);
    for (const input of all<HTMLInputElement>("[data-pair]")) input.value = (prefs.ownPair ?? PAIRS[0])[input.dataset.pair as "a" | "b"];
  };

  panel.addEventListener("click", ({ target }) => {
    const button = (target as Element).closest<HTMLElement>("button");
    if (!button) return;
    const { style, value, own } = button.dataset;
    if (style) change({ style: style as VisPrefs["style"] });
    else if (value) change({ [button.closest<HTMLElement>("[data-choice]")!.dataset.choice!]: value });
    else if (own) change({ own: Number(own) });
    else if (button.classList.contains("vp-reset")) change({ ...DEFAULT_PREFS.visualizer, shuffle: false, style: visPrefs().style });
  });
  panel.addEventListener("input", ({ target }) => {
    const input = target as HTMLInputElement;
    const range = RANGES.find(({ key }) => key === input.dataset.range);
    if (range) change({ [range.key]: Number(input.value) * range.each });
    else if (input.dataset.switch) change({ [input.dataset.switch]: input.checked });
    else if (input.dataset.pair) change({ own: -1, ownPair: { ...(visPrefs().ownPair ?? { a: PAIRS[0].a, b: PAIRS[0].b }), [input.dataset.pair]: input.value } });
    else if ("follow" in input.dataset) setPrefs({ followOsu: input.checked });
  });
  for (const group of all(".vp-seg")) attachSegIndicator(group);

  const showFollow = (): void => {
    panel.querySelector<HTMLInputElement>("[data-follow]")!.checked = follow.status.kind !== "off";
    panel.querySelector(".vp-status")!.innerHTML = statusText();
    panel.classList.toggle("vp-alone", follow.status.kind === "off");
  };
  // it's put into the page only after this, and told about until it's gone from there
  let there = false;
  const stop = follow.bus.on("status", () => {
    if (there && !panel.isConnected) return stop();
    there = panel.isConnected;
    showFollow();
  });
  showFollow();
  show();
  return show;
}
