/* index.ts: the companion window, a small one over the game. The plays come from Rust (live.rs), most of the rest
 * from the app's window, which also does what's asked for here (lib/companion-feed.ts).
 *
 * Only the panel is to be seen of it. Under the cursor it fades, and clicks go through to the game unless Ctrl is
 * held; while a map is played it's gone. Rust does both and says so (companion.rs). */
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "../styles/tokens.css";
import "../styles/base.css";
import "../styles/controls.css";
import "../styles/page.css";
import "../styles/companion.css";
import { api, onLivePlay } from "../lib/api";
import { type CompanionAsk, type CompanionFeed, companionPrefs, type CompanionSize, type NextFrom } from "../lib/companion";
import { t, tn } from "../lib/i18n";
import { isBest } from "../lib/live";
import { loadPrefs, setPrefs, store } from "../lib/store";
import type { UiPrefs } from "../lib/types";
import { initControls, type MenuEntry, openMenu, reduceMotion } from "../ui/controls";
import { injectIconSprite } from "../ui/icons";
import { applyAppearance } from "../ui/theme";
import { FROM, panelHtml } from "./parts";
import { loadPlays, loadPool, price, priceAll, skip, state, suggestion } from "./state";

const WIDTHS: Record<CompanionSize, number> = { mini: 280, normal: 280, full: 336 };
const SIZES = Object.keys(WIDTHS) as CompanionSize[];
/** what's left of the width for a part, and the height a menu needs beside the panel */
const INSET = 48;
const MENU = 320;
/** ms: how often it looks by itself, as times go by and a session ends, and until a dragged window has settled */
const EVERY = 60_000;
const SETTLED = 500;

const panel = document.getElementById("companion")!;
const { classList, dataset } = document.body;
const ask = (what: CompanionAsk): Promise<void> => emitTo("main", "companion-do", what);

// ── drawing ──

let drawn = "";
let menuOpen = false;
/** a play that has only just come */
let fresh: string | null = null;
/** nothing's drawn until then: something moves */
let busyUntil = 0;
let later = 0;

function draw(): void {
  clearTimeout(later);
  const wait = busyUntil - performance.now();
  if (wait > 0) return void (later = window.setTimeout(draw, wait));
  if (menuOpen) return;
  const html = panelHtml(WIDTHS[state.prefs.size] - INSET);
  if (html !== drawn) {
    const scrolled = panel.querySelector(".rows")?.scrollTop ?? 0;
    panel.innerHTML = drawn = html;
    panel.querySelector(".rows")?.scrollTo(0, scrolled);
  }
  if (fresh && fresh === state.session[0]?.id) welcome(isBest(state.session[0]));
  void fit();
}

/** A new play drops in, and a new best shines. */
function welcome(best: boolean): void {
  fresh = null;
  const card = panel.querySelector(".last, .only");
  if (!card || !state.prefs.motion || reduceMotion()) return;
  busyUntil = performance.now() + (best ? 1700 : 800);
  card.animate({ translate: ["0 -14px", "0 0"], opacity: [0, 1] }, { duration: 500, easing: "cubic-bezier(.16, 1, .3, 1)" });
  card.querySelector(".grade")?.animate({ scale: [2.6, 1], rotate: ["-20deg", "0deg"], opacity: [0, 1] }, { duration: 550, delay: 180, easing: "cubic-bezier(.34, 1.56, .64, 1)", fill: "backwards" });
  if (best) card.animate({ backgroundPosition: ["150% 0", "-60% 0"] }, { duration: 1200, delay: 450, pseudoElement: "::after" });
}

let size = "";
/** The window gets as large as the panel, and `more` higher. */
async function fit(more = 0): Promise<void> {
  const [width, height, { scale }] = [WIDTHS[state.prefs.size], Math.ceil(panel.offsetHeight) + more, state.prefs];
  if (size === (size = [width, height, scale].join())) return;
  const resized = new Promise((done) => {
    addEventListener("resize", done, { once: true });
    setTimeout(done, 300);
  });
  // it stays at one edge of the window, so that it doesn't move while that grows
  classList.toggle("top", !(await api.fitCompanion(width, height, scale)));
  await resized;
}

// ── what's new ──

function usePrefs(): void {
  const prefs = (state.prefs = companionPrefs(store.prefs));
  applyAppearance();
  dataset.size = prefs.size;
  classList.toggle("away", prefs.hide && !!state.playing);
  panel.style.width = `${WIDTHS[prefs.size]}px`;
  panel.style.maxHeight = `${Math.floor(screen.availHeight / Math.max(1, prefs.scale)) - 24}px`;
  panel.style.opacity = "";
  panel.style.setProperty("--seen", `${prefs.opacity}`);
  void api.companionOptions(prefs.hide, prefs.through);
}

async function look(): Promise<void> {
  await Promise.all([loadPlays(), loadPool()]);
  // it's to come with its pp
  if (fresh) await price(state.session[0]);
  draw();
  if (await priceAll()) draw();
}

/** Where it's dragged to is where it opens the next time. It also moves when it grows, which doesn't count. */
function rememberPlace(): void {
  let dragged = false;
  let settled = 0;
  panel.addEventListener("mousedown", ({ target }) => void (dragged ||= !!(target as Element).closest("[data-tauri-drag-region]")));
  void getCurrentWindow().onMoved(() => {
    if (!dragged) return;
    clearTimeout(settled);
    settled = window.setTimeout(() => {
      dragged = false;
      void api.companionMoved().then((at) => at && ask({ do: "set", prefs: { at } }));
    }, SETTLED);
  });
}

// ── clicks ──

async function menu(at: HTMLElement, entries: MenuEntry[]): Promise<void> {
  menuOpen = true;
  await fit(MENU);
  openMenu(at, entries, {
    minWidth: 200,
    onClose() {
      menuOpen = false;
      draw();
    },
  });
}
function poolEntries(): MenuEntry[] {
  const sources = { osumate: t("Your collections"), lazer: t("In osu!lazer"), stable: t("In osu!stable") };
  const choose = (companionPool: string): void => {
    setPrefs({ companionPool });
    void look();
  };
  const entries = Object.entries(sources).flatMap(([source, group]): MenuEntry[] => {
    const pools = state.pools.filter((pool) => pool.source === source);
    return pools.length ? [{ group }, ...pools.map(({ id, name, count }) => ({
      label: name, hint: tn(count, "{n} map", "{n} maps"), radio: "pool", checked: id === store.prefs.companionPool, action: () => choose(id),
    }))] : [];
  });
  return entries.length ? entries : [{ label: t("No collections yet"), disabled: true }];
}
const fromEntries = (): MenuEntry[] => (Object.entries(FROM) as [NextFrom, string][]).map(([next, label]) => ({ label, radio: "from", checked: next === state.prefs.next, action: () => ask({ do: "set", prefs: { next } }) }));

const resize = (by: 1 | -1): void => void ask({ do: "set", prefs: { size: SIZES[SIZES.indexOf(state.prefs.size) + by] } });
const withMap = (what: "osu" | "page" | "later"): void => {
  const map = suggestion();
  if (!map) return;
  if (what === "later") state.later.add(map.key);
  void ask({ do: what, map });
};

const actions: Record<string, (el: HTMLElement) => void> = {
  smaller: () => resize(-1),
  bigger: () => resize(1),
  settings: () => void ask({ do: "settings" }),
  skills: () => void ask({ do: "skills" }),
  close: () => void emitTo("main", "companion-closed").finally(() => api.closeCompanion()),
  rested: () => void (state.rested = Date.now()),
  daily: () => state.feed?.daily && void ask({ do: "page", map: state.feed.daily.map }),
  osu: () => withMap("osu"),
  page: () => withMap("page"),
  later: () => withMap("later"),
  skip() {
    const map = suggestion();
    if (map) skip(map);
  },
  from: (el) => void menu(el, fromEntries()),
  pool: (el) => void menu(el, poolEntries()),
};

panel.addEventListener("click", ({ target }) => {
  const el = (target as Element).closest<HTMLElement>("[data-do], [data-score]");
  if (!el) return;
  const { do: what, score } = el.dataset;
  if (score) return void emitTo("main", "show-score", score).then(() => api.showMain());
  busyUntil = 0;
  actions[what!](el);
  draw();
});
// a cover that isn't there
panel.addEventListener("error", ({ target }) => (target as HTMLElement).remove(), true);
addEventListener("contextmenu", (event) => event.preventDefault());

// ── it begins ──

async function begin(): Promise<void> {
  await api.getSettings().then(loadPrefs, (error) => console.warn("The settings didn't come:", error));
  injectIconSprite();
  initControls();
  const hint = document.createElement("p");
  hint.className = "hint";
  hint.textContent = t("Hold Ctrl to click");
  document.body.append(hint);
  usePrefs();
  rememberPlace();

  void listen<boolean>("companion-through", ({ payload }) => void classList.toggle("through", payload));
  void listen<string | null>("companion-playing", ({ payload }) => {
    state.playing = payload;
    classList.toggle("away", state.prefs.hide && !!payload);
    draw();
  });
  void listen<Partial<UiPrefs>>("companion-prefs", ({ payload }) => {
    Object.assign(store.prefs, payload);
    usePrefs();
    draw();
  });
  void listen<CompanionFeed>("companion-feed", ({ payload }) => {
    state.feed = payload;
    draw();
  });
  void onLivePlay(({ id }) => {
    fresh = id;
    void look();
  });
  await look();
  void ask({ do: "hello" });
  setInterval(look, EVERY);
}
void begin();
