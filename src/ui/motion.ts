/* motion.ts — how osu!mate moves: a few gestures, used everywhere.
 *
 *  - The edge:  pages and the menu are wiped in along a bowed edge, a band of accent on it.
 *  - Unmask:    headings and pictures are uncovered from the top where they stand.
 *  - The bar:   an accent bar runs over a small label and leaves its words behind.
 *  - Lift, fan: panels rise into place; a row of cards spreads out from one stack.
 *
 * A page's parts are introduced when it opens, the ones further down as they're scrolled to.
 * Everything runs as Web Animations, so nothing is hidden by a stylesheet waiting for a script. */
import { reduceMotion } from "./controls";
import { softArtByHand } from "./soft-art";

/** WebKitGTK repaints too slowly for any of this (soft-art.ts) */
export const still = (): boolean => reduceMotion() || softArtByHand;

const WIPE = "cubic-bezier(.7, 0, .15, 1)";
const SETTLE = "cubic-bezier(.16, 1, .3, 1)";

// ── the edge ───────────────────────────────────────────────────────────────

const POINTS = 14;
const STEPS = 16;
/** how far the middle of the edge hangs below its ends, % of the height */
const BOW = 11;
/** past the box at the sides, so shadows aren't cut */
const OUT = 12;

/** `edge` at height y (%), left to right */
function edge(y: number, bow: number): string[] {
  return Array.from({ length: POINTS + 1 }, (_, i) => {
    const x = i / POINTS;
    return `${(x * (100 + OUT * 2) - OUT).toFixed(2)}% ${(y + bow * (1 - (2 * x - 1) ** 2)).toFixed(2)}%`;
  });
}
const L = `${-OUT}%`;
const R = `${100 + OUT}%`;
const above = (y: number, bow: number): string => `polygon(${[`${L} ${L}`, ...edge(y, bow), `${R} ${L}`].join(",")})`;
const below = (y: number, bow: number): string => `polygon(${[`${L} ${R}`, ...edge(y, bow), `${R} ${R}`].join(",")})`;
const between = (a: [number, number], b: [number, number]): string => `polygon(${[...edge(...a), ...edge(...b).reverse()].join(",")})`;

/** off at once, fastest before the middle, a long landing: no wait after a click */
const ease = (t: number): number => (t < 0.38 ? 0.5 * (t / 0.38) ** 1.9 : 1 - 0.5 * ((1 - t) / 0.62) ** 3.1);
/** where the edge is at time t (0–1): from the top to the bottom, straight at both */
function drop(t: number): [number, number] {
  const p = ease(Math.min(1, Math.max(0, t)));
  return [p * 100, Math.sin(p * Math.PI) * BOW];
}
const frames = (clip: (t: number) => string): Keyframe[] => Array.from({ length: STEPS + 1 }, (_, i) => ({ clipPath: clip(i / STEPS) }));
const UNCOVER = frames((t) => above(...drop(t)));

const PAGE_MS = 620;
/** the band's thickness, as a share of the wipe's time */
const BAND = 0.16;

/** One page takes over from another along the edge; `back`: downwards, else upwards. */
export function wipePage(host: HTMLElement, out: HTMLElement, into: HTMLElement, back: boolean, done: () => void): () => void {
  const at = (t: number, late: number): [number, number] => {
    const [y, bow] = drop(t * (1 + BAND) - late);
    return [back ? y : 100 - y, bow];
  };
  const band = document.createElement("div");
  band.className = "page-band";
  host.appendChild(band);
  const o: KeyframeAnimationOptions = { duration: PAGE_MS, fill: "both" };
  const runs = [
    out.animate(frames((t) => (back ? below : above)(...at(t, 0))), o),
    band.animate(frames((t) => between(at(t, 0), at(t, BAND))), o),
    into.animate(frames((t) => (back ? above : below)(...at(t, BAND))), o),
  ];
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    runs.forEach((a) => a.cancel());
    band.remove();
    done();
  };
  const timer = setTimeout(end, PAGE_MS);
  return end;
}

// ── the gestures ───────────────────────────────────────────────────────────

const COVERED = "inset(-10% -4% 112% -4%)";
const OPEN = "inset(-10% -4% -24% -4%)";

const unmask = (el: Element, delay: number, duration = 620): Animation[] =>
  [el.animate([{ clipPath: COVERED }, { clipPath: OPEN }], { duration, delay, easing: WIPE, fill: "both" })];

const uncover = (el: Element, delay: number, duration = 680): Animation[] => [el.animate(UNCOVER, { duration, delay, fill: "both" })];

function bar(el: Element, delay: number, duration = 760): Animation[] {
  el.classList.add("has-bar");
  const o: KeyframeAnimationOptions = { duration, delay, fill: "both" };
  return [
    el.animate([{ webkitTextFillColor: "transparent" }, { webkitTextFillColor: "transparent", offset: 0.5 }, { webkitTextFillColor: "currentcolor", offset: 0.5 }, { webkitTextFillColor: "currentcolor" }], o),
    el.animate(
      [
        { transform: "scaleX(0)", transformOrigin: "0 50%", easing: WIPE },
        { transform: "scaleX(1)", transformOrigin: "0 50%", offset: 0.5 },
        { transform: "scaleX(1)", transformOrigin: "100% 50%", offset: 0.5, easing: WIPE },
        { transform: "scaleX(0)", transformOrigin: "100% 50%" },
      ],
      { ...o, pseudoElement: "::after" },
    ),
  ];
}

const lift = (el: Element, delay: number): Animation[] =>
  [el.animate([{ opacity: 0, transform: "translateY(56px)" }, { opacity: 1, transform: "none" }], { duration: 900, delay, easing: SETTLE, fill: "both" })];

/** A row's cards, dealt from a stack in its middle. */
function fan(el: Element, delay: number): Animation[] {
  const cards = [...el.children].slice(0, 9) as HTMLElement[];
  // every place first, then every card: one layout
  const width = el.clientWidth;
  const first = cards[0]?.offsetLeft ?? 0;
  const aways = cards.map((c) => width / 2 - (c.offsetLeft - first + c.offsetWidth / 2));
  return cards.flatMap((c, i) => {
    const away = aways[i];
    if (Math.abs(away) > width) return [];
    const turn = Math.max(-16, Math.min(16, (-away / Math.max(1, width / 2)) * 14));
    return [c.animate([{ opacity: 0, transform: `translate(${away}px, 60px) rotate(${turn}deg) scale(.86)` }, { opacity: 1, offset: 0.25 }, { transform: "none" }], { duration: 1000, delay: delay + i * 28, easing: SETTLE, fill: "both" })];
  });
}

// ── a page's parts ─────────────────────────────────────────────────────────

const PARTS: [selector: string, gesture: (el: Element, delay: number) => Animation[]][] = [
  [".view-title, .set-title, .bt-title, .section-title, .profile-who h2, .profile-panel-head h2", unmask],
  [".view-sub, .set-kicker, .set-artist, .bt .label-caps, .profile-stat > span", bar],
  [".bt-cover, .set-hero-art, .profile-hero, .card-art, .profile-fav-cover", uncover],
  [".bt, .hist-tile, .profile-modes, .profile-stat, .profile-tabs, .profile-panel, .diff, .details-grid > .panel", lift],
  [".shelf-track", fan],
];
const ANY = PARTS.map(([s]) => s).join(",");
/** a page's parts arriving this long after it opened still belong to its entrance */
const INTRO_MS = 1800;
/** at most, so a page of hundreds of pictures doesn't start hundreds of clocks */
const MOST = 160;

let page: HTMLElement | null = null;
let opened = 0;
let wait = 0;
/** introduced already: a page drawing itself again doesn't enter again */
let seen = new Set<string>();
let running: Animation[] = [];
const waiting = new Map<Element, Animation[]>();

const scrolledTo = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((entries) => {
  let k = 0;
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    scrolledTo!.unobserve(e.target);
    const runs = waiting.get(e.target);
    waiting.delete(e.target);
    runs?.forEach((a) => {
      a.effect?.updateTiming({ delay: k * 55 });
      a.play();
    });
    k++;
  }
});

function gestureOf(el: Element): ((el: Element, delay: number) => Animation[]) | undefined {
  return PARTS.find(([s]) => el.matches(s))?.[1];
}

/** finished animations let go, so what the stylesheet says holds again */
function track(runs: Animation[]): void {
  for (const a of runs) {
    running.push(a);
    a.onfinish = () => {
      a.cancel();
      running = running.filter((x) => x !== a);
    };
  }
}

function introduce(els: Element[]): void {
  const since = performance.now() - opened;
  const intro = since < INTRO_MS;
  const height = window.innerHeight;
  const now: Element[] = [];
  const later: Element[] = [];
  // read every place first, then start: one layout
  for (const el of els.slice(0, MOST)) {
    const r = el.getBoundingClientRect();
    if (!r.width || waiting.has(el)) continue;
    const key = `${el.className}|${el.textContent?.slice(0, 60)}|${el.querySelector("img")?.getAttribute("src") ?? ""}`;
    if (r.top >= height) later.push(el);
    else if (intro && r.bottom > 0 && !seen.has(key)) now.push(el);
    seen.add(key);
  }
  const start = Math.max(0, wait - since);
  now.forEach((el, k) => track(gestureOf(el)!(el, start + Math.min(k * 24, 380))));
  if (!scrolledTo) return;
  for (const el of later) {
    const runs = gestureOf(el)!(el, 0);
    runs.forEach((a) => a.pause());
    track(runs);
    waiting.set(el, runs);
    scrolledTo.observe(el);
  }
}

const ROWS = ".vrow";
const drawn = new MutationObserver((changes) => {
  const found = new Set<Element>();
  for (const c of changes)
    for (const n of c.addedNodes) {
      // a long list's rows come and go with every scroll, hundreds at a time
      if (!(n instanceof HTMLElement) || n.matches(ROWS) || (c.target as Element).closest?.(ROWS)) continue;
      if (n.matches(ANY)) found.add(n);
      n.querySelectorAll(ANY).forEach((el) => found.add(el));
    }
  if (found.size) introduce([...found]);
});

/** The page left: whatever still waited or ran on it is simply there. */
export function endPage(): void {
  drawn.disconnect();
  scrolledTo?.disconnect();
  waiting.clear();
  running.splice(0).forEach((a) => a.cancel());
  page = null;
}

/** A page opened: its parts come in `after` ms (once the wipe or the menu uncovers them). */
export function beginPage(el: HTMLElement, after: number): void {
  endPage();
  if (still()) return;
  page = el;
  opened = performance.now();
  wait = after;
  seen = new Set();
  introduce([...el.querySelectorAll(ANY)]);
  drawn.observe(el, { childList: true, subtree: true });
}

// ── scrolling: columns that trail, lines that run faster ───────────────────

let lag = 0;
let lagFrame = 0;
let lastTop = 0;
let lastEl: Element | null = null;

function settle(): void {
  lag *= 0.86;
  const rest = Math.abs(lag) < 0.3;
  if (rest) lag = 0;
  const el = lastEl as HTMLElement | null;
  if (el) {
    // on the cards themselves: a variable on the page would restyle everything in it
    if (el.classList.contains("lib-view"))
      for (const card of el.querySelectorAll<HTMLElement>(".card:nth-child(even)")) card.style.translate = lag ? `0 ${lag.toFixed(1)}px` : "";
  }
  lagFrame = rest ? 0 : requestAnimationFrame(settle);
}

export function followScroll(content: HTMLElement): void {
  content.addEventListener("scroll", (e) => {
    const el = e.target as HTMLElement;
    if (el !== page || still()) return;
    const top = el.scrollTop;
    if (el !== lastEl) lastTop = top;
    lastEl = el;
    lag = Math.max(-46, Math.min(46, lag + (top - lastTop) * 0.16));
    lastTop = top;
    if (!lagFrame) lagFrame = requestAnimationFrame(settle);
  }, { capture: true, passive: true });
}

// ── the menu ───────────────────────────────────────────────────────────────

/** The menu's one timeline: played forwards to open it, backwards (and quicker) to close it. */
export class Sheet {
  private runs: Animation[] = [];
  private token = 0;
  constructor(private el: HTMLElement) {
    // the pictures lean away from the pointer
    el.addEventListener("pointermove", (e) => {
      if (still()) return;
      el.style.setProperty("--mx", (e.clientX / window.innerWidth - 0.5).toFixed(3));
      el.style.setProperty("--my", (e.clientY / window.innerHeight - 0.5).toFixed(3));
    }, { passive: true });
  }

  private build(): void {
    const all = (s: string) => [...this.el.querySelectorAll(s)].filter((x) => (x as HTMLElement).getClientRects().length);
    const at = <T>(s: string, from: number, step: number, g: (el: Element, delay: number) => T[]) => all(s).flatMap((el, i) => g(el, from + i * step));
    this.runs = [
      this.el.animate(UNCOVER, { duration: 620, fill: "both" }),
      ...at(".drawer-tile", 260, 80, (el, d) => uncover(el, d, 640)),
      ...at(".nav .nav-label, .nav .ic", 330, 18, (el, d) => unmask(el, d, 460)),
      ...at(".side-search, .side-box, .side-foot > :not(.side-sep)", 380, 70, (el, d) => unmask(el, d, 480)),
      ...at(".drawer-heading, .profile-name, .profile-sub, .side-box-label", 460, 60, (el, d) => bar(el, d, 640)),
    ];
    // all as long as the longest, so played backwards they start together
    const end = Math.max(...this.runs.map((a) => +(a.effect!.getComputedTiming().endTime ?? 0)));
    for (const a of this.runs) a.effect!.updateTiming({ endDelay: end - +(a.effect!.getComputedTiming().endTime ?? 0) });
  }

  private play(rate: number, then: () => void): void {
    const token = ++this.token;
    for (const a of this.runs) {
      a.updatePlaybackRate(rate);
      a.play();
    }
    void Promise.all(this.runs.map((a) => a.finished)).then(() => token === this.token && then(), () => undefined);
  }

  private clear(): void {
    this.runs.splice(0).forEach((a) => a.cancel());
  }

  open(): void {
    document.body.classList.remove("drawer-closing");
    if (still()) return;
    if (!this.runs.length) this.build();
    this.play(1, () => this.clear());
  }

  close(): void {
    if (still()) return this.clear();
    document.body.classList.add("drawer-closing");
    if (!this.runs.length) {
      this.build();
      for (const a of this.runs) a.finish();
    }
    this.play(-1.6, () => {
      this.clear();
      document.body.classList.remove("drawer-closing");
    });
  }
}

/** when a page under the closing menu comes to light, ms */
export const UNDER_SHEET = 430;
/** when a wiped-in page is far enough in to start */
export const UNDER_WIPE = 260;
