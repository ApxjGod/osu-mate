/* companion.ts — the companion window: small, in a corner, on top of the game. In parts that can be
 * switched off (Settings › Companion): the session so far, the last play with its pp and misses,
 * where the accuracy goes, pp and XP gained, a goal for the day, today's challenge, a map to play
 * next, a pool to work through and the plays before. One line, normal or full.
 *
 * Plays come from the replays lazer saves (src-tauri/src/live.rs, event `live-play`). Settings,
 * suggestions and the level come from the main window (lib/companion-feed: `companion-prefs`,
 * `companion-feed`), which also does what's clicked here (`companion-do`).
 *
 * The window is transparent around the panel. While the cursor is over it, clicks go through to
 * the game and the panel fades (event `companion-through`, from lib.rs); holding Ctrl makes it
 * clickable. While a map is played (`companion-playing`) it's invisible. Its size follows the
 * panel (`fit_companion`). */
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/controls.css";
import "./styles/page.css";
import "./styles/companion.css";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, asApiError, onLivePlay, osuCoverUrl, thumbUrl } from "./lib/api";
import {
  companionPrefs, countsForPp, drift, goalNow, missesOfPlay, nextOf, playXp, ppGain, ppHits, ppMods, sittingFor, trendLine,
  type CompanionAsk, type CompanionFeed, type CompanionPrefs, type CompanionSize, type NextFrom, type NextMap,
} from "./lib/companion";
import { duration, esc, num, pct, rankInfo, srChip } from "./lib/format";
import { isBest, playMods, rankNumber, sessionStart, summary } from "./lib/live";
import { loadPrefs, setPrefs, store } from "./lib/store";
import type { LivePlay, PoolChoice, PoolRow, UiPrefs } from "./lib/types";
import { applyAppearance } from "./ui/theme";
import { icon, injectIconSprite, type IconName } from "./ui/icons";
import { initControls, openMenu, type MenuEntry } from "./ui/controls";
import { t, tn } from "./lib/i18n";

const root = document.getElementById("companion")!;
/** this session's plays and today's, newest first */
let plays: LivePlay[] = [];
let today: LivePlay[] = [];
let recentAll: LivePlay[] = [];
let start = Date.now();
let choices: PoolChoice[] = [];
let pool: PoolRow[] = [];
let feed: CompanionFeed | null = null;
let prefs: CompanionPrefs = companionPrefs({});
/** the map being played in osu!, off its window's title */
let playing: string | null = null;
/** maps skipped, and put on the Play later list from here */
const skipped = new Set<string>();
const saved = new Set<string>();
/** pp by play (null: can't be worked out) */
const worth = new Map<string, { pp: number; maxCombo: number } | null>();
/** the play that just came in: it's shown with an animation, once */
let fresh: string | null = null;
let goalWas = -1;
/** the break reminder was put away at */
let rested = 0;
/** a menu is open: the window is taller than the panel for it */
let menuOpen = false;
/** room beside the panel for a menu */
const MENU_ROOM = 320;
const WIDTH: Record<CompanionSize, number> = { mini: 264, normal: 264, full: 320 };
const SIZES: CompanionSize[] = ["mini", "normal", "full"];

const ask = (a: CompanionAsk): void => void emitTo("main", "companion-do", a);

async function boot(): Promise<void> {
  try {
    loadPrefs(await api.getSettings());
  } catch (e) {
    console.warn("[companion]", asApiError(e).message);
  }
  injectIconSprite();
  initControls();
  root.addEventListener("click", (e) => click(e.target as Element));
  root.addEventListener("error", (e) => (e.target as HTMLElement).remove(), true);
  const hint = document.createElement("div");
  hint.className = "cmp-hint";
  hint.textContent = t("Hold Ctrl to click");
  document.body.append(hint);
  applyPrefs();
  void listen<boolean>("companion-through", (e) => document.body.classList.toggle("through", e.payload));
  void listen<string | null>("companion-playing", (e) => {
    playing = e.payload;
    document.body.classList.toggle("away", prefs.hide && !!playing);
    if (!menuOpen) render();
  });
  void listen<Partial<UiPrefs>>("companion-prefs", (e) => {
    Object.assign(store.prefs, e.payload);
    applyPrefs();
    render();
  });
  void listen<CompanionFeed>("companion-feed", (e) => {
    feed = e.payload;
    if (!menuOpen) render();
  });
  // no webview menu here either
  window.addEventListener("contextmenu", (e) => e.preventDefault());
  watchDrag();
  await refresh();
  ask({ do: "hello" });
  void onLivePlay((p) => {
    fresh = p.id;
    void refresh();
  });
  // relative times and the session's end (an hour without a play)
  setInterval(() => void refresh(), 60_000);
}

function applyPrefs(): void {
  prefs = companionPrefs(store.prefs);
  applyAppearance();
  document.body.classList.toggle("away", prefs.hide && !!playing);
  document.body.dataset.size = prefs.size;
  root.style.width = `${WIDTH[prefs.size]}px`;
  root.style.maxHeight = `${Math.floor(screen.availHeight / Math.max(1, prefs.scale)) - 24}px`;
  root.style.setProperty("--cmp-opacity", String(prefs.opacity));
  void api.companionOptions(prefs.hide, prefs.through);
}

/** After a drag, where it was put is remembered. (Moves from its own resizing aren't.) */
function watchDrag(): void {
  let dragged = false;
  let timer = 0;
  root.addEventListener("mousedown", (e) => {
    if ((e.target as Element).closest("[data-tauri-drag-region]")) dragged = true;
  });
  void getCurrentWindow().onMoved(() => {
    if (!dragged) return;
    clearTimeout(timer);
    timer = window.setTimeout(async () => {
      dragged = false;
      const at = await api.companionMoved().catch(() => null);
      if (at) ask({ do: "set", prefs: { at } });
    }, 500);
  });
}

async function refresh(): Promise<void> {
  const now = Date.now();
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  recentAll = await api.livePlays(now - 24 * 3600_000).catch(() => []);
  start = sessionStart(recentAll, now);
  plays = recentAll.filter((p) => p.date >= start - 1);
  today = recentAll.filter((p) => p.date >= midnight);
  if (prefs.parts.pool) {
    choices = await api.poolChoices().catch(() => []);
    const id = store.prefs.companionPool;
    pool = id && choices.some((c) => c.id === id) ? await api.poolRows(id, start).catch(() => []) : [];
  }
  // a new play comes in with its pp, not a moment before it
  if (fresh && plays[0]) await priceOne(plays[0]);
  if (!menuOpen) render();
  void price();
}

async function priceOne(p: LivePlay): Promise<void> {
  if (worth.has(p.id)) return;
  const sheet = p.map ? await api.getPp(p.map, ppMods(p.mods), p.rate ?? 1, [ppHits(p)]).catch(() => null) : null;
  worth.set(p.id, sheet?.plays[0] ? { pp: sheet.plays[0].pp, maxCombo: sheet.maxCombo } : null);
}

/** Works out the session's pp, the newest play first. */
let pricing = false;
async function price(): Promise<void> {
  if (pricing) return;
  pricing = true;
  try {
    for (const p of plays.slice(0, 60)) {
      if (worth.has(p.id)) continue;
      await priceOne(p);
      if (p === plays[0] && !menuOpen) render();
    }
  } finally {
    pricing = false;
  }
  if (!menuOpen) render();
}

// ── the panel ─────────────────────────────────────────────────────────────

let drawn = "";
/** a new play is coming in: what changes meanwhile waits for its animation */
let holdUntil = 0;
let held = 0;
function render(): void {
  clearTimeout(held);
  const wait = holdUntil - Date.now();
  if (wait > 0) {
    held = window.setTimeout(() => !menuOpen && render(), wait);
    return;
  }
  const html = prefs.size === "mini" ? miniHtml() : panelHtml();
  // the same again: animations and covers are left alone
  if (html !== drawn) {
    drawn = html;
    const pools = root.querySelector(".cmp-pool-rows")?.scrollTop ?? 0;
    root.innerHTML = html;
    const rows = root.querySelector(".cmp-pool-rows");
    if (rows) rows.scrollTop = pools;
  }
  if (fresh && plays[0]?.id === fresh) celebrate();
  if (!menuOpen) void fit();
}

/** The new play comes in; a new best shines. */
function celebrate(): void {
  const last = root.querySelector<HTMLElement>(".cmp-last, .cmp-mini");
  fresh = null;
  if (!last || !prefs.motion || store.prefs.reduceMotion) return;
  holdUntil = Date.now() + (isBest(plays[0]) ? 1600 : 700);
  const ease = "cubic-bezier(.2,.9,.25,1)";
  last.animate([{ opacity: 0, transform: "translateY(10px) scale(.97)" }, { opacity: 1, transform: "none" }], { duration: 420, easing: ease });
  last.querySelector(".cmp-grade")?.animate([{ transform: "scale(2.4) rotate(-14deg)", opacity: 0 }, { transform: "scale(.92)", opacity: 1, offset: 0.7 }, { transform: "none" }], { duration: 520, delay: 160, easing: ease, fill: "backwards" });
  if (isBest(plays[0])) {
    const shine = document.createElement("i");
    shine.className = "cmp-shine";
    last.append(shine);
    shine.animate([{ transform: "translateX(-120%)" }, { transform: "translateX(320%)" }], { duration: 1100, delay: 420, easing: "ease-out", fill: "both" }).onfinish = () => shine.remove();
  }
}

/** fits the window to the panel, with `extra` room beside it; resolves once the window has its size */
let fitted = "";
function fit(extra = 0): Promise<void> {
  const width = WIDTH[prefs.size];
  const height = Math.ceil(root.getBoundingClientRect().height) + extra;
  const want = `${width}×${height}×${prefs.scale}`;
  if (want === fitted) return Promise.resolve();
  fitted = want;
  return new Promise((done) => {
    const timer = setTimeout(done, 300);
    window.addEventListener("resize", () => (clearTimeout(timer), done()), { once: true });
    // the panel sits against the edge that stays, a menu's room is on the other side
    void api.fitCompanion(width, height, prefs.scale).then((bottom) => document.body.classList.toggle("from-top", !bottom));
  });
}

const button = (act: string, name: IconName, label: string): string =>
  `<button class="icon-btn sm" type="button" data-act="${act}" data-tip="${label}" aria-label="${label}">${icon(name)}</button>`;

function barButtons(): string {
  const at = SIZES.indexOf(prefs.size);
  return `<span class="cmp-btns">
    ${at > 0 ? button("smaller", "minus", t("Smaller")) : ""}
    ${at < SIZES.length - 1 ? button("bigger", "plus", t("Bigger")) : ""}
    ${button("settings", "settings", t("Companion settings"))}
    ${button("close", "x", t("Close"))}
  </span>`;
}

const deltaHtml = (p: LivePlay): string => {
  if (p.bestBefore === null) return `<span class="num up">${t("First pass")}</span>`;
  const d = p.accuracy - p.bestBefore;
  return `<span class="num${isBest(p) ? " up" : ""}">${d >= 0 ? `+${pct(d)}` : `−${pct(-d)}`}</span>`;
};

function miniHtml(): string {
  const p = plays[0];
  const g = p && rankInfo(rankNumber(p.rank));
  return `<div class="cmp-mini" data-tauri-drag-region>
    ${g ? `<b class="cmp-grade" style="--c:${g.color}">${g.label}</b><b class="num">${pct(p.accuracy)}</b>${deltaHtml(p)}` : `<span data-tauri-drag-region>${t("No plays yet")}</span>`}
    ${p ? `<span class="cmp-mini-n num" data-tauri-drag-region>${tn(plays.length, "{n} play", "{n} plays")}</span>` : ""}
    ${barButtons()}
  </div>`;
}

function panelHtml(): string {
  const on = prefs.parts;
  const now = on.now && playing;
  return `
    <header class="cmp-bar" data-tauri-drag-region>
      <span class="cmp-brand${now ? " live" : ""}" data-tauri-drag-region>${now ? esc(playing!) : t("This session")}</span>
      ${barButtons()}
    </header>
    ${restHtml()}
    ${on.stats ? statsHtml() : ""}
    ${on.last ? lastHtml() : ""}
    ${on.trend ? trendHtml() : ""}
    ${on.gains ? gainsHtml() : ""}
    ${on.goal ? goalHtml() : ""}
    ${on.daily ? dailyHtml() : ""}
    ${on.next ? nextHtml() : ""}
    ${on.pool ? poolHtml() : ""}
    ${on.recent && prefs.size === "full" ? recentHtml() : ""}`;
}

function statsHtml(): string {
  const s = summary(plays);
  return `<section class="cmp-stats">
      <div><i>${t("Plays")}</i><b class="num">${num(s.plays)}</b></div>
      <div><i>${t("Time")}</i><b class="num">${s.time ? duration(s.time) : "–"}</b></div>
      <div><i>${t("Acc")}</i><b class="num">${s.accuracy === null ? "–" : pct(s.accuracy)}</b></div>
      <div data-tip="${t("New bests")}"><i>${t("Bests")}</i><b class="num">${num(s.bests)}</b></div>
    </section>`;
}

const online = (): boolean => !!store.settings?.online;
const coverHtml = (m: { bg: string | null; set: number | null }): string => {
  const src = m.bg ? thumbUrl(m.bg, 360) : m.set && online() ? osuCoverUrl(m.set) : "";
  return src ? `<img class="cmp-cover" src="${esc(src)}" alt="" />` : "";
};

function lastHtml(): string {
  const p = plays[0];
  if (!p) return `<p class="cmp-empty">${t("Pass a map in osu!lazer and it shows up here.")}</p>`;
  const g = rankInfo(rankNumber(p.rank));
  const mods = playMods(p);
  const w = worth.get(p.id);
  const misses = missesOfPlay(p);
  const s = p.statistics ?? {};
  const hits = prefs.size === "full"
    ? (["perfect", "great", "good", "ok", "meh", "miss"] as const).filter((k) => s[k]).map((k) => `<span class="cmp-hit" data-k="${k}">${k} <b class="num">${num(s[k])}</b></span>`).join("")
    : "";
  return `
    <button class="cmp-last" type="button" data-id="${esc(p.id)}" data-tip="${t("Open the score in osu!mate")}">
      ${coverHtml({ bg: p.bg, set: p.setOnline })}
      <span class="cmp-last-main">
        <span class="cmp-grade" style="--c:${g.color}">${g.label}</span>
        <span class="cmp-last-text">
          <b>${esc(p.title ?? t("A play"))}</b>
          <span>${esc([p.version ? `[${p.version}]` : "", mods].filter(Boolean).join(" "))}</span>
        </span>
        <span class="cmp-last-acc"><b class="num">${pct(p.accuracy)}</b>${deltaHtml(p)}</span>
      </span>
      <span class="cmp-chips">
        ${p.stars !== null ? srChip(p.stars, "sm") : ""}
        ${w ? `<span class="cmp-chip num">${num(Math.round(w.pp))}pp</span>` : ""}
        <span class="cmp-chip num${misses ? "" : " good"}">${misses ? tn(misses, "{n} miss", "{n} misses") : t("No misses")}</span>
        <span class="cmp-chip num">${num(p.combo)}${w?.maxCombo ? ` / ${num(w.maxCombo)}` : ""}x</span>
        ${isBest(p) && p.bestBefore !== null ? `<span class="cmp-chip best">${t("New best")}</span>` : ""}
      </span>
      ${hits ? `<span class="cmp-hits">${hits}</span>` : ""}
    </button>`;
}

function trendHtml(): string {
  const acc = plays.slice(0, 25).map((p) => p.accuracy).reverse();
  if (acc.length < 2) return "";
  // the box's inside, so the line isn't stretched
  const width = WIDTH[prefs.size] - 48;
  const { path, dots } = trendLine(acc, width, 26);
  const d = drift(acc);
  const word = d === null ? "" : Math.abs(d) < 0.003 ? t("Steady") : d > 0 ? t("Last 5: +{d}", { d: pct(d) }) : t("Last 5: −{d}", { d: pct(-d) });
  const [x, y] = dots[dots.length - 1];
  return `<section class="cmp-box">
      <div class="cmp-line"><span class="label-caps">${t("Accuracy")}</span><span class="num cmp-soft${d !== null && d >= 0.003 ? " up" : ""}">${word}</span></div>
      <svg class="cmp-trend" viewBox="-4 -4 ${width + 8} 34" aria-hidden="true"><path d="${path}L${width} 30L0 30Z" class="fill"/><path d="${path}" class="line"/><circle cx="${x}" cy="${y}" r="3.2"/></svg>
    </section>`;
}

const barHtml = (part: number, done = false): string => `<div class="cmp-meter${done ? " done" : ""}"><i style="width:${Math.round(Math.min(1, Math.max(0, part)) * 1000) / 10}%"></i></div>`;

/** the session's pp: what it adds to the total when the top plays are known, else its best play */
function ppHtml(): string {
  const priced = plays.filter((p) => countsForPp(p) && worth.get(p.id));
  const session = (mode: number) => priced.filter((p) => p.mode === mode).map((p) => ({ beatmap: p.beatmap!, pp: worth.get(p.id)!.pp }));
  const modes = [...new Set(priced.map((p) => p.mode))].filter((m) => feed?.tops[m]?.length);
  if (modes.length || (!priced.length && Object.keys(feed?.tops ?? {}).length)) {
    const gain = modes.reduce((n, m) => n + ppGain(feed!.tops[m], session(m), start), 0);
    return `<span data-tip="${t("About how much this session adds to your pp")}"><b class="num">+${num(Math.round(gain * 10) / 10)}</b> pp</span>`;
  }
  const best = Math.max(0, ...plays.map((p) => worth.get(p.id)?.pp ?? 0));
  return best ? `<span data-tip="${t("The best play of this session")}"><b class="num">${num(Math.round(best))}</b> pp</span>` : "";
}

function gainsHtml(): string {
  const xp = plays.reduce((n, p) => n + playXp(p), 0);
  const lv = feed?.xp;
  return `<section class="cmp-box">
      <div class="cmp-line cmp-gains">${ppHtml()}<span><b class="num">+${num(xp)}</b> XP</span>${lv ? `<span class="cmp-soft">${t("Level {n}", { n: num(lv.level) })}</span>` : ""}</div>
      ${lv ? barHtml((lv.xp - lv.from) / Math.max(1, lv.to - lv.from)) : ""}
    </section>`;
}

function goalHtml(): string {
  const { kind, n } = prefs.goal;
  const have = goalNow(kind, today);
  const done = have >= n;
  // reached just now
  const pop = done && goalWas >= 0 && goalWas < n;
  goalWas = have;
  const of = { have: num(have), n: num(n) };
  const text = kind === "maps" ? t("{have} of {n} maps", of) : kind === "xp" ? t("{have} of {n} XP", of) : t("{have} of {n} min", of);
  return `<section class="cmp-box${pop && prefs.motion ? " pop" : ""}">
      <div class="cmp-line"><span class="label-caps">${t("Today's goal")}</span><span class="num cmp-soft${done ? " up" : ""}">${done ? t("Done") : text}</span></div>
      ${barHtml(have / n, done)}
    </section>`;
}

function dailyHtml(): string {
  const d = feed?.daily;
  if (!d) return "";
  return `<button class="cmp-box cmp-daily${d.done ? " done" : ""}" type="button" data-act="daily" data-tip="${t("Open its page")}">
      <span class="cmp-tick">${d.done ? icon("check") : ""}</span>
      <span class="cmp-row-text"><b>${esc(d.map.title)}</b><span>${t("Today's challenge")} · ${d.done ? t("Streak: {n}", { n: num(d.streak) }) : t("{acc} or better", { acc: pct(d.acc, 1) })}</span></span>
      ${srChip(d.map.stars, "sm")}
    </button>`;
}

const FROM = (): Record<NextFrom, string> => ({ level: t("Your level"), later: t("Play later"), practice: t("Practice maps") });
const shownNext = (): NextMap | null => (feed ? nextOf(feed.next[prefs.next], skipped, plays) : null);

function nextHtml(): string {
  if (!feed) return "";
  const m = shownNext();
  const head = `<div class="cmp-line"><span class="label-caps">${t("Play next")}</span><button class="cmp-pick" type="button" data-act="from">${FROM()[prefs.next]}${icon("chevron-down")}</button></div>`;
  if (!m) {
    const none = prefs.next === "later" ? t("Your Play later list is empty.") : prefs.next === "practice" ? t("Find practice maps in Skills and they show up here.") : t("Pass a few maps and suggestions show up here.");
    return `<section class="cmp-next empty">${head}<p class="cmp-empty">${none}</p>${prefs.next === "practice" ? `<button class="btn btn-sm" type="button" data-act="skills">${t("Open Skills")}</button>` : ""}</section>`;
  }
  const kept = saved.has(m.key) || prefs.next === "later";
  return `<section class="cmp-next">
      ${head}
      <button class="cmp-next-map" type="button" data-act="page" data-tip="${t("Open its page")}">
        ${coverHtml(m)}
        <span class="cmp-row-text"><b>${esc(m.title)}</b><span>${esc(m.artist)} · ${esc(m.version)}</span></span>
        <span class="cmp-chips">
          ${m.stars ? srChip(m.stars, "sm") : ""}
          ${m.length ? `<span class="cmp-chip num">${duration(m.length)}</span>` : ""}
          ${m.mods.length ? `<span class="cmp-chip">${esc(m.mods.join(""))}</span>` : ""}
          ${m.skill ? `<span class="cmp-chip">${esc(m.skill)}</span>` : ""}
        </span>
      </button>
      <div class="cmp-next-acts">
        <button class="btn btn-primary btn-sm" type="button" data-act="osu">${icon("play")}<span>${t("Open in osu!")}</span></button>
        ${prefs.next === "later" ? "" : button("later", kept ? "check" : "clock", kept ? t("On your Play later list") : t("Play later"))}
        ${button("skip", "skip-forward", t("Another map"))}
      </div>
    </section>`;
}

function restHtml(): string {
  if (!prefs.breaks || Date.now() - rested < prefs.breakAfter * 60_000) return "";
  const min = sittingFor(plays, Date.now());
  const tired = !!feed?.tired;
  if (min < prefs.breakAfter && !tired) return "";
  const text = tired ? t("Your accuracy is dropping. A short break may help.") : t("{n} minutes without a break. Time to stretch?", { n: num(min) });
  return `<section class="cmp-box cmp-rest">${icon("moon")}<span>${text}</span><button class="btn btn-sm" type="button" data-act="rested">OK</button></section>`;
}

function recentHtml(): string {
  const before = recentAll.slice(1, 7);
  if (!before.length) return "";
  return `<section class="cmp-recent"><div class="cmp-line"><span class="label-caps">${t("Before that")}</span></div>${before
    .map((p) => {
      const g = rankInfo(rankNumber(p.rank));
      return `<button class="cmp-row cmp-last-row" type="button" data-id="${esc(p.id)}"><b class="cmp-grade" style="--c:${g.color}">${g.label}</b><span class="cmp-row-text"><b>${esc(p.title ?? t("A play"))}</b><span>${esc([p.version ?? "", playMods(p)].filter(Boolean).join(" "))}</span></span><span class="cmp-row-acc num">${pct(p.accuracy)}</span></button>`;
    })
    .join("")}</section>`;
}

function poolHtml(): string {
  const id = store.prefs.companionPool;
  const choice = choices.find((c) => c.id === id);
  const head = `
    <div class="cmp-line">
      <span class="label-caps">${t("Pool")}</span>
      <button class="cmp-pick" type="button" data-act="pool"${choice ? "" : ` data-tip="${t("Pick a collection to work through it: each difficulty is ticked off once you pass it this session.")}"`}>${esc(choice?.name ?? t("Pick a collection"))}${icon("chevron-down")}</button>
    </div>`;
  if (!choice) return `<section class="cmp-pool">${head}</section>`;
  const done = pool.filter((r) => r.plays > 0).length;
  return `
    <section class="cmp-pool">
      ${head}
      <div class="cmp-pool-sub num">${t("{done} of {n} passed this session", { done: num(done), n: num(pool.length) })}</div>
      <div class="cmp-pool-rows">${pool
        .map(
          (r) => `
        <div class="cmp-row${r.plays ? " done" : ""}${r.map ? "" : " missing"}">
          <span class="cmp-tick">${r.plays ? icon("check") : ""}</span>
          <span class="cmp-row-text"><b>${esc(r.title ?? t("Not in the library"))}</b><span>${esc(r.version ?? "")}</span></span>
          ${r.stars !== null ? srChip(r.stars, "sm") : ""}
          <span class="cmp-row-acc num" data-tip="${r.best !== null ? t("Best ever {acc}", { acc: pct(r.best) }) : t("No pass yet")}">${r.bestNow !== null ? pct(r.bestNow) : r.best !== null ? `<i>${pct(r.best)}</i>` : "–"}</span>
        </div>`,
        )
        .join("")}</div>
    </section>`;
}

// ── clicks ────────────────────────────────────────────────────────────────

function menu(at: HTMLElement, entries: MenuEntry[]): void {
  menuOpen = true;
  void fit(MENU_ROOM).then(() =>
    openMenu(at, entries, {
      minWidth: 200,
      onClose: () => {
        menuOpen = false;
        render();
      },
    }),
  );
}

const resize = (by: number): void => ask({ do: "set", prefs: { size: SIZES[Math.min(SIZES.length - 1, Math.max(0, SIZES.indexOf(prefs.size) + by))] } });

function click(target: Element): void {
  holdUntil = 0;
  const score = target.closest<HTMLElement>("[data-id]");
  if (score) {
    void emitTo("main", "show-score", score.dataset.id).then(() => api.showMain());
    return;
  }
  const at = target.closest<HTMLElement>("[data-act]");
  if (!at) return;
  const m = shownNext();
  switch (at.dataset.act) {
    case "close":
      return void emitTo("main", "companion-closed").finally(() => void api.closeCompanion());
    case "smaller":
      return resize(-1);
    case "bigger":
      return resize(1);
    case "settings":
      return ask({ do: "settings" });
    case "skills":
      return ask({ do: "skills" });
    case "rested":
      rested = Date.now();
      return render();
    case "daily":
      return feed?.daily ? ask({ do: "page", map: feed.daily.map }) : undefined;
    case "osu":
      return m ? ask({ do: "osu", map: m }) : undefined;
    case "page":
      return m ? ask({ do: "page", map: m }) : undefined;
    case "later":
      if (!m || saved.has(m.key)) return;
      saved.add(m.key);
      ask({ do: "later", map: m });
      return render();
    case "skip": {
      if (!m) return;
      skipped.add(m.key);
      // all seen: round again
      if (feed!.next[prefs.next].every((x) => skipped.has(x.key))) skipped.clear();
      return render();
    }
    case "from":
      return menu(at, (["level", "later", "practice"] as const).map((v) => ({ label: FROM()[v], radio: "from", checked: v === prefs.next, action: () => ask({ do: "set", prefs: { next: v } }) })));
    case "pool":
      return poolMenu(at);
  }
}

function poolMenu(at: HTMLElement): void {
  const entries: MenuEntry[] = [];
  const groups: [PoolChoice["source"], string][] = [
    ["osumate", t("Your collections")],
    ["lazer", t("In osu!lazer")],
    ["stable", t("In osu!stable")],
  ];
  for (const [source, label] of groups) {
    const list = choices.filter((c) => c.source === source);
    if (!list.length) continue;
    entries.push({ group: label });
    for (const c of list) {
      entries.push({
        label: c.name,
        hint: tn(c.count, "{n} map", "{n} maps"),
        radio: "pool",
        checked: c.id === store.prefs.companionPool,
        action: () => {
          setPrefs({ companionPool: c.id });
          void refresh();
        },
      });
    }
  }
  if (!entries.length) entries.push({ label: t("No collections yet"), disabled: true });
  menu(at, entries);
}

void boot();
