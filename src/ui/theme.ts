/* theme.ts: how the app is coloured. The accent is the strongest colour of the cover that's on, or a chosen one;
 * the cover itself is behind everything, very blurred. */
import { t } from "../lib/i18n";
import { DEFAULT_ACCENT, store } from "../lib/store";
import { coloursOf, hexRgb, hslToRgb, rgbToHsl, type Rgb } from "../lib/vis/palette";
import { firstOut } from "./keep";
import { softArt, softArtByHand } from "./soft-art";
import { clamp } from "./tween";

/** What there is to choose from: osu!mate's own first, then once around the wheel. */
export const ACCENT_PRESETS = [
  { label: t("Violet"), color: DEFAULT_ACCENT },
  { label: t("Berry"), color: "#d65cf0" },
  { label: t("Rose"), color: "#ff6f9f" },
  { label: t("Flame"), color: "#ff7648" },
  { label: t("Honey"), color: "#f2b340" },
  { label: t("Leaf"), color: "#7fcf5a" },
  { label: t("Mint"), color: "#3fd0a4" },
  { label: t("Ice"), color: "#55b4ff" },
];

const hex = (colour: Rgb): string => `#${colour.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

/** How bright it looks, 0 to 1 (WCAG's relative luminance). */
function brightness(colour: Rgb): number {
  const [r, g, b] = colour.map((v) => (v <= 10 ? v / 3295 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Any colour as an accent: for surfaces, for text (the ink), and what can be read on it. */
export function deriveAccent(color: string, light = false): { accent: string; ink: string; onAccent: string } {
  const [hue, saturation, lightness] = rgbToHsl(hexRgb(color));
  const strong = clamp(saturation, 0.55, 0.92);
  const middle = clamp(lightness, 0.56, 0.68);
  const accent = hslToRgb(hue, strong, middle);
  // text on white has to be dark, on black light
  const ink = light ? hslToRgb(hue, Math.min(strong, 0.9), clamp(middle - 0.2, 0.38, 0.46)) : hslToRgb(hue, Math.min(strong, 0.85), clamp(middle + 0.18, 0.76, 0.85));
  return { accent: hex(accent), ink: hex(ink), onAccent: brightness(accent) > 0.32 ? "#0b0c0e" : "#ffffff" };
}

// ── the accent ──

/** the colour of the cover that's on */
let fromCover: string | null = null;

function paint(): void {
  const { accentMode, accent: chosen, theme } = store.prefs;
  const color = (accentMode === "dynamic" && fromCover) || chosen || DEFAULT_ACCENT;
  const { accent, ink, onAccent } = deriveAccent(color, theme === "light");
  // the fullscreen is dark in the light theme, too
  const colours = { "--accent": accent, "--accent-ink": ink, "--accent-ink-dark": deriveAccent(color).ink, "--on-accent": onAccent };
  for (const [name, value] of Object.entries(colours)) document.documentElement.style.setProperty(name, value);
}

const LOOK = 48;
const found = new Map<string, Promise<string | null>>();

/** The strongest colour of a picture; null if it has none, or can't be looked at. */
export const colorFromImage = (url: string): Promise<string | null> => firstOut(found, url, 400, () => look(url).catch(() => null));

async function look(url: string): Promise<string | null> {
  const picture = new Image();
  picture.crossOrigin = "anonymous";
  picture.src = url;
  await picture.decode();
  const canvas = Object.assign(document.createElement("canvas"), { width: LOOK, height: LOOK });
  const paper = canvas.getContext("2d", { willReadFrequently: true })!;
  paper.drawImage(picture, 0, 0, LOOK, LOOK);
  const colours = coloursOf(paper.getImageData(0, 0, LOOK, LOOK).data);
  return colours && hex(colours.a);
}

// ── the cover behind everything ──

/** ms until the one before is gone (window.css) */
const FADE = 1000;
let cover: string | null = null;
let layer: HTMLElement | null = null;

function backdrop(): HTMLElement {
  if (layer) return layer;
  layer = document.createElement("div");
  layer.className = "ambient";
  layer.setAttribute("aria-hidden", "true");
  layer.innerHTML = `<div class="ambient-scrim"></div>`;
  document.body.prepend(layer);
  return layer;
}
const covers = (): HTMLElement[] => [...backdrop().querySelectorAll<HTMLElement>(".ambient-art")];

/** The picture as an element, once it can be shown. */
async function prepare(url: string): Promise<HTMLElement | null> {
  const light = store.prefs.theme === "light";
  // blurred as window.css would do it
  if (softArtByHand) return softArt(url, { saturate: light ? 1.3 : 1.45, brightness: light ? 1.18 : 0.78 });
  const picture = new Image();
  picture.alt = "";
  picture.src = url;
  return picture.decode().then(() => picture, () => null);
}

async function showCover(url: string | null): Promise<void> {
  cover = url;
  const next = url && store.prefs.ambient ? await prepare(url) : null;
  // another one came meanwhile
  if (cover !== url || (url && store.prefs.ambient && !next)) return;
  const old = covers();
  if (next) {
    next.className = "ambient-art";
    layer!.lastElementChild!.before(next);
    void next.offsetWidth;
    next.classList.add("on");
  }
  // the one before stays under the new one until that covers it
  setTimeout(() => old.forEach((one) => one.remove()), FADE);
  if (!next) old.forEach((one) => one.classList.remove("on"));
}

/** The picture the page is about, or the song that plays; null: none. */
export async function setContentArt(url: string | null): Promise<void> {
  if (url !== cover) void showCover(url);
  const color = url ? await colorFromImage(url) : null;
  if (url !== cover) return;
  fromCover = color;
  paint();
}

/** Puts everything the settings say about looks into effect. */
export function applyAppearance(): void {
  const { theme, reduceMotion, compact, colorBlind, contrast, ambient, textSize = 1 } = store.prefs;
  const root = document.documentElement;
  root.dataset.theme = theme;
  for (const [name, on] of Object.entries({ "reduce-motion": reduceMotion, compact, hc: contrast, "color-blind": colorBlind })) root.classList.toggle(name, !!on);
  root.style.setProperty("--fs", `${textSize * (compact ? 0.9 : 1)}`);
  document.body.classList.toggle("ambient-off", !ambient);
  paint();
  void showCover(cover);
}
