/* palette.ts: colours for the visualizer, and the two that stand for a picture. */

export type Rgb = [red: number, green: number, blue: number];

export interface Palette {
  a: Rgb;
  b: Rgb;
}

export const WHITE: Rgb = [255, 255, 255];

export const css = (colour: Rgb, alpha = 1): string => `rgba(${colour.map(Math.trunc).join()},${alpha})`;
export const mix = (from: Rgb, to: Rgb, share: number): Rgb => from.map((v, i) => v + (to[i] - v) * share) as Rgb;

/** "#fff" or "#8b7cff" as a colour; the app's violet for anything else. */
export function hexRgb(hex: string): Rgb {
  const digits = /^#?([\da-f]{6}|[\da-f]{3})/i.exec(hex.trim())?.[1] ?? "8b7cff";
  const pairs = digits.length < 6 ? [...digits].map((digit) => digit + digit) : digits.match(/../g)!;
  return pairs.map((pair) => parseInt(pair, 16)) as Rgb;
}

/** Hue in degrees, saturation and lightness from 0 to 1. */
export function rgbToHsl(colour: Rgb): [number, number, number] {
  const [r, g, b] = colour.map((v) => v / 255);
  const [low, high] = [Math.min(r, g, b), Math.max(r, g, b)];
  const spread = high - low;
  const light = (low + high) / 2;
  if (!spread) return [0, 0, light];
  const turn = high === r ? (g - b) / spread : high === g ? 2 + (b - r) / spread : 4 + (r - g) / spread;
  return [(turn * 60 + 360) % 360, spread / (1 - Math.abs(2 * light - 1)), light];
}

export function hslToRgb(hue: number, saturation: number, light: number): Rgb {
  const reach = saturation * Math.min(light, 1 - light);
  return [0, 8, 4].map((offset) => {
    const at = (offset + hue / 30) % 12;
    return 255 * (light - reach * Math.max(-1, Math.min(at - 3, 9 - at, 1)));
  }) as Rgb;
}

/** the colour circle is cut into this many pieces */
const PIECES = 24;
/** hues at least this many pieces apart look like two colours */
const APART = 3;

interface Shade {
  /** how much of it there is, counting strong colours more */
  weight: number;
  /** the hue as a sum of arrows, so 359° and 1° meet at 0° */
  x: number;
  y: number;
  saturation: number;
  light: number;
}

/** It has to be seen on a dark stage. */
const onStage = (hue: number, saturation: number, light: number): Rgb => hslToRgb((hue + 360) % 360, Math.max(0.6, saturation), Math.max(0.62, Math.min(0.74, light)));

const COLOURLESS: Palette = { a: hexRgb("#c3bfe0"), b: hexRgb("#8f9bd6") };
export const paletteOf = (rgba: ArrayLike<number>): Palette => coloursOf(rgba) ?? COLOURLESS;

/** The strongest colour of a picture's pixels (RGBA) and the strongest that's clearly another one; null if it's
 * all grey. A small copy of the picture is enough. */
export function coloursOf(rgba: ArrayLike<number>): Palette | null {
  const shades = Array.from({ length: PIECES }, (): Shade => ({ weight: 0, x: 0, y: 0, saturation: 0, light: 0 }));
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const [hue, saturation, light] = rgbToHsl([rgba[i], rgba[i + 1], rgba[i + 2]]);
    // near black and near white nobody sees a colour, whatever the numbers say
    const seen = Math.max(0, 1 - Math.abs(light - 0.5) / 0.48);
    const weight = saturation ** 1.5 * seen;
    if (weight < 0.005) continue;
    const shade = shades[Math.floor((hue / 360) * PIECES) % PIECES];
    const angle = (hue * Math.PI) / 180;
    shade.weight += weight;
    shade.x += Math.cos(angle) * weight;
    shade.y += Math.sin(angle) * weight;
    shade.saturation += saturation * weight;
    shade.light += light * weight;
  }
  // a colour rarely stays in one piece: its neighbours count for it too
  const strength = shades.map(({ weight }, i) => weight + (shades[(i + 1) % PIECES].weight + shades[(i + PIECES - 1) % PIECES].weight) / 2);
  const strongest = (from: (i: number) => boolean): number =>
    strength.reduce((best, value, i) => (from(i) && shades[i].weight > 0 && value > (strength[best] ?? 0) ? i : best), -1);
  const first = strongest(() => true);
  if (first < 0) return null;
  const distance = (i: number): number => Math.min(Math.abs(i - first), PIECES - Math.abs(i - first));
  const second = strongest((i) => distance(i) >= APART);

  const read = ({ weight, x, y, saturation, light }: Shade): [number, number, number] => [(Math.atan2(y, x) * 180) / Math.PI, saturation / weight, light / weight];
  const [hue, saturation, light] = read(shades[first]);
  const enough = second >= 0 && strength[second] > strength[first] * 0.04;
  return {
    a: onStage(hue, saturation, light),
    b: enough ? onStage(...read(shades[second])) : onStage(hue + 40, saturation, light + 0.08),
  };
}
