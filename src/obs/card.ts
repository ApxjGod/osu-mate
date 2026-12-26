/* card.ts: the song card (/obs/card). As a map begins it says which it is, waits a few seconds and goes; the line
 * along its bottom runs out until then. Trying again doesn't bring it back, unless one was away for a while.
 *
 * In the address: `delay` and `hold`, in seconds, and `side=right`. */
import { bpm, duration, esc, fixed, MODE_LABEL, pct, srColor, srInk } from "../lib/format";
import { t } from "../lib/i18n";
import type { ObsMap } from "../lib/obs-parts";
import { STATE } from "../lib/tosu";
import { reduceMotion } from "../ui/controls";
import { icon, injectIconSprite } from "../ui/icons";
import { artUrl, heard, options, parts } from "./link";
import { live } from "./live";
import { colourFrom, option, rankNamed, starsAt } from "./shared";

/** ms away from a map after which it's introduced again */
const AWAY = 10_000;
/** ms to wait for what osu!mate knows about a map; then what osu! says has to do */
const PATIENCE = 4000;

/** Only what tosu knows of the map that's on. */
function plain(): ObsMap | null {
  const { now } = live;
  if (!now?.title) return null;
  const { md5, title, artist, version, mode, keys } = now;
  return { md5, title, artist, version, mode, keys, id: null, creator: "", bg: null, audio: null, beats: [], kiai: [], dan: null, patterns: [], sr: null, srDt: null, srHt: null, bpm: 0, length: 0, best: null };
}

function cardHtml(map: ObsMap, rate: number): string {
  const rating = starsAt(map, rate);
  const facts: [string, string][] = [
    ["BPM", map.bpm ? bpm(map.bpm * rate) : ""], [t("Length"), map.length ? duration(map.length / rate) : ""],
    [t("Dan"), map.dan ?? ""], [t("Patterns"), map.patterns.join(", ")],
    [t("Your best"), map.best ? `${rankNamed(map.best.rank)?.label ?? ""} ${pct(map.best.accuracy)}`.trim() : ""],
  ];
  const picture = map.bg ? `<img alt="" src="${artUrl(map.bg, 640)}">` : "";
  const lines = [
    `<p class="song-kind">${rating ? `<b class="rating" style="--c:${srColor(rating)};--ink:${srInk(rating)}">${icon("star")}<span data-stars="${rating}">${fixed(rating, 2)}</span></b>` : ""}<span>${esc(map.mode === 3 && map.keys ? `${map.keys}K` : MODE_LABEL[map.mode] ?? "")}</span><em>${esc(map.version)}</em></p>`,
    `<h1>${esc(map.title)}</h1>`,
    `<p class="song-by">${esc(map.artist)}${map.creator ? `<span>${esc(t("mapped by {name}", { name: map.creator }))}</span>` : ""}</p>`,
    `<dl>${facts.filter(([, fact]) => fact).map(([name, fact]) => `<div><dt>${name}</dt><dd>${esc(fact)}</dd></div>`).join("")}</dl>`,
  ];
  return `<div class="song-behind">${picture}</div><div class="song-cover">${picture}</div>
    <div class="song-words">${lines.map((line, i) => `<div style="--i:${i}">${line}</div>`).join("")}</div><i class="song-time"></i>`;
}

/** The stars go up to what they are. */
function countStars(card: HTMLElement): void {
  const el = card.querySelector<HTMLElement>("[data-stars]");
  if (!el || reduceMotion()) return;
  const [goal, begun] = [Number(el.dataset.stars), performance.now() + 350];
  const step = (ms: number): void => {
    const x = Math.max(0, Math.min(1, (ms - begun) / 800));
    el.textContent = fixed(goal * (1 - (1 - x) ** 4), 2);
    if (x < 1 && el.isConnected) requestAnimationFrame(step);
  };
  step(begun);
}

export function start(root: HTMLElement): void {
  injectIconSprite();
  const [delay, hold] = [option("delay", 1, 0, 30), option("hold", 7, 2, 60)].map((seconds) => seconds * 1000);
  const card = document.createElement("article");
  card.className = "song";
  card.classList.toggle("right", options.get("side") === "right");
  card.style.setProperty("--hold", `${hold}ms`);
  root.append(card);

  let next = 0;
  const later = (what: () => void, ms: number): void => {
    clearTimeout(next);
    next = window.setTimeout(what, ms);
  };
  const hide = (): void => {
    clearTimeout(next);
    card.classList.remove("in");
  };

  function introduce(md5: string, patience: number): void {
    const map = parts.map?.md5 === md5 ? parts.map : patience > 0 ? null : plain();
    if (!map) return later(() => introduce(md5, patience - 150), 150);
    card.innerHTML = cardHtml(map, live.now?.md5 === md5 ? live.now.rate : 1);
    void colourFrom(map.bg);
    card.classList.remove("in");
    void card.offsetWidth;
    card.classList.add("in");
    countStars(card);
    later(hide, hold);
  }

  let last = "";
  let there = -Infinity;
  live.bus.on("message", ({ state }) => {
    if (live.begun || state === STATE.resultScreen) there = performance.now();
  });
  live.bus.on("begin", ({ md5 }) => {
    const again = md5 === last && performance.now() - there < AWAY;
    last = md5;
    if (!again) later(() => introduce(md5, PATIENCE), delay);
  });
  live.bus.on("leave", hide);
  // "Show now", in the settings
  heard.on("cue", (cue) => {
    const md5 = live.now?.md5 || parts.map?.md5;
    if (cue?.kind === "card" && md5) introduce(md5, PATIENCE);
  });
}
