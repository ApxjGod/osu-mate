/* skin-wishes.ts: what one can look for in skins: whose site, which style, which screen, what it's good for. */
import type { SkinWish } from "../../lib/api";
import { t } from "../../lib/i18n";
import type { SelectOption } from "../../ui/controls";

export const NO_WISH: SkinWish = { query: "", mode: "", site: "", style: "", ratio: "", good: "", newest: false };

export const SITES: SelectOption<string>[] = [
  { value: "", label: t("All sites") },
  { value: "osuskins.org", label: "osuskins.org" },
  { value: "compendium.skinship.xyz", label: "Skinship Compendium" },
  { value: "osuskins.net", label: "osuskins.net" },
];

export const STYLES: SelectOption<string>[] = [
  { value: "", label: t("Any style") },
  { value: "anime", label: "Anime" },
  { value: "minimalistic", label: t("Minimal") },
  { value: "game", label: t("From a game") },
  { value: "eyecandy", label: t("Eye candy") },
  { value: "joke", label: t("Joke") },
];

const RATIOS = ["16:9", "16:10", "4:3", "21:9", "32:9"];
const share = (ratio: string): number => {
  const [w, h] = ratio.split(":").map(Number);
  return w / h;
};

/** The one of these shapes a screen comes closest to. */
export function closest(width: number, height: number): string {
  const off = (ratio: string): number => Math.abs(share(ratio) - width / height);
  return RATIOS.reduce((best, ratio) => (off(ratio) < off(best) ? ratio : best));
}

export function screens(own = closest(screen.width || 16, screen.height || 9)): SelectOption<string>[] {
  return [{ value: "", label: t("Any screen") }, ...RATIOS.map((ratio) => ({ value: ratio, label: ratio === own ? t("{ratio} (your screen)", { ratio }) : ratio }))];
}

interface Good extends SelectOption<string> {
  /** how one knows */
  why: string;
}
const NAMED = t("Skins players recommend for this by name, on the osu! forum and in skin guides. Taste differs, so try a few.");
const TITLED = t("Skins whose maker says so in the title.");
export const GOOD: Good[] = [
  { value: "", label: t("Anything"), why: "" },
  { value: "streams", label: t("Streams"), group: t("Kinds of maps"), why: NAMED },
  { value: "aim", label: t("Aim and jumps"), group: t("Kinds of maps"), why: NAMED },
  { value: "tech", label: t("Tech and reading"), group: t("Kinds of maps"), why: NAMED },
  { value: "dt", label: "DoubleTime", group: t("Mods"), why: TITLED },
  { value: "hidden", label: "Hidden", group: t("Mods"), why: TITLED },
  { value: "easy", label: "Easy", group: t("Mods"), why: TITLED },
  { value: "players", label: t("Top players' skins"), group: t("More"), why: t("Skins named after top players. The players haven't confirmed them.") },
  { value: "instafade", label: t("Circles that vanish at once"), group: t("More"), why: TITLED },
  { value: "colourblind", label: t("Colour blindness"), group: t("More"), why: t("Marked as fit for it in the Skinship Compendium.") },
];

export const wishes = ({ site, style, ratio, good, newest }: SkinWish): boolean => !!(site || style || ratio || good || newest);
