/* looks.ts: how osu!mate looks, and how the music comes and goes. */
import { fixed } from "../../lib/format";
import { lang, LANGS, switchLang, t } from "../../lib/i18n";
import { flushPrefs, setPrefs, store } from "../../lib/store";
import type { UiPrefs } from "../../lib/types";
import { ACCENT_PRESETS, applyAppearance } from "../../ui/theme";
import { choices, type Page, slider } from "./rows";

const paint = (patch: Partial<UiPrefs>): void => {
  setPrefs(patch);
  applyAppearance();
};

/** The accent's colours: some that go well, and any other. */
function swatches(): HTMLElement {
  const box = document.createElement("div");
  box.className = "swatches";
  const own = document.createElement("input");
  own.type = "color";
  own.className = "swatch swatch-own";
  own.setAttribute("aria-label", t("Another colour"));
  own.dataset.tip = t("Another colour");
  const mark = (): void => {
    const now = store.prefs.accent;
    let preset = false;
    for (const one of box.querySelectorAll<HTMLElement>("button")) {
      const on = one.dataset.colour === now;
      preset ||= on;
      one.classList.toggle("active", on);
      one.setAttribute("aria-pressed", `${on}`);
    }
    own.value = now;
    own.classList.toggle("active", !preset);
    own.style.setProperty("--c", now);
  };
  for (const { label, color } of ACCENT_PRESETS) {
    const one = document.createElement("button");
    one.type = "button";
    one.className = "swatch";
    one.dataset.colour = color;
    one.dataset.tip = label;
    one.setAttribute("aria-label", label);
    one.style.setProperty("--c", color);
    one.addEventListener("click", () => {
      paint({ accent: color });
      mark();
    });
    box.append(one);
  }
  own.addEventListener("input", () => {
    paint({ accent: own.value });
    mark();
  });
  box.append(own);
  mark();
  return box;
}

export function looksPage(page: Page): void {
  const { theme, accentMode, textSize = 1 } = store.prefs;
  page.row(t("Language"), t("osu!mate's window starts again in it."),
    choices(LANGS.map(({ id, label }) => ({ value: id, label, lang: id })), lang, (next) =>
      switchLang(next, (chosen) => {
        setPrefs({ lang: chosen });
        return flushPrefs();
      })));

  page.heading(t("Colours"));
  page.row(t("Theme"), "", choices(
    [{ value: "dark", label: t("Dark") }, { value: "oled", label: "OLED" }, { value: "light", label: t("Light") }], theme, (value) => paint({ theme: value })));
  page.row(t("Accent colour"), t("\"From artwork\" picks it up from the background of what you're looking at or listening to."), choices(
    [{ value: "dynamic", label: t("From artwork") }, { value: "fixed", label: t("Fixed") }], accentMode, (value) => {
      paint({ accentMode: value });
      fixedColour.show(value === "fixed");
    }));
  const fixedColour = page.row(t("Fixed colour"), "", swatches());
  fixedColour.show(accentMode === "fixed");
  page.switch("ambient", t("Ambient background"), t("A soft, blurred version of the current artwork behind the app."));

  page.heading(t("Easier to read"));
  page.row(t("Text size"), "", slider(t("Text size"), [80, 130, 5], Math.round(textSize * 100), (value) => `${value}%`, (value) => paint({ textSize: value / 100 })));
  page.switch("compact", t("Compact"), t("Smaller cards, rows and text, so more fits on the screen."));
  page.switch("contrast", t("High contrast"), t("Stronger text and lines."));
  page.switch("colorBlind", t("Colours for colour blindness"), t("Blue and orange instead of green and red for better and worse."));
  page.switch("reduceMotion", t("Reduce motion"), t("Turns off transitions and animations."));
  page.switch("unicode", t("Original-language metadata"), t("Show titles and artists in their original script (e.g. Japanese) when available."));
}

export function listeningPage(page: Page): void {
  page.switch("skipSilence", t("Skip the silence at the start"), t("A song starts where its sound does, not in the quiet before it."));
  const seconds = (value: number): string => (value ? t("{s} s", { s: fixed(value, 1) }) : t("Off"));
  const fade = (key: "fadeIn" | "fadeOut", title: string, about: string): void =>
    void page.row(title, about, slider(title, [0, 5, 0.1], store.prefs[key], seconds, (value) => setPrefs({ [key]: value })));
  fade("fadeIn", t("Fade in"), t("How softly a song comes in after another one."));
  fade("fadeOut", t("Fade out"), t("How softly a song goes before the next one: at its end, and when you skip it."));
  page.switch("controller", t("Controller"), t("While osu!mate is in front: A plays and pauses, the shoulder buttons change the song, the D-pad seeks and changes the volume."), { missing: true });
}
