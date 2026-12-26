/* i18n.ts: osu!mate in more than one language. Texts are written in English where they're used, and the
 * English is what the others are looked up by: t("Library"), t("Logged in as {name}", { name }),
 * tn(count, "{n} set", "{n} sets"). They have to be plain strings, so i18n.test.ts finds them all and
 * says which ones a language lacks. The language is decided before anything else runs, and another one
 * starts the window again: texts are read all over the place, once. */
import { de, rust } from "../locales/de";
import "./saved-names";

export const LANGS = [{ id: "en", label: "English" }, { id: "de", label: "Deutsch" }] as const;
export type Lang = (typeof LANGS)[number]["id"];
type Values = Record<string, string | number>;

/** Kept beside the settings too, as those are read too late. */
const KEPT = "osu-mate.lang";
const known = (value: unknown): value is Lang => LANGS.some(({ id }) => id === value);

function kept(): Lang | null {
  try {
    const value = localStorage.getItem(KEPT);
    return known(value) ? value : null;
  } catch {
    return null;
  }
}
/** Keeps it; false if that isn't possible. */
function keep(next: Lang): boolean {
  try {
    localStorage.setItem(KEPT, next);
    return true;
  } catch {
    return false;
  }
}

/** What the computer speaks, or English. */
export const systemLang = (): Lang => (globalThis.navigator?.language?.toLowerCase().startsWith("de") ? "de" : "en");
export const lang: Lang = kept() ?? systemLang();
/** for numbers and dates */
export const locale = { en: "en-GB", de: "de-DE" }[lang];
const words: Record<string, string> | null = { en: null, de }[lang];
if (globalThis.document) document.documentElement.lang = lang;

const fill = (text: string, values: Values = {}): string => text.replace(/\{(\w+)\}/g, (hole, name: string) => (Object.hasOwn(values, name) ? `${values[name]}` : hole));

export const t = (text: string, values?: Values): string => fill(words?.[text] ?? text, values);

const count = new Intl.NumberFormat(locale);
/** For one, or for any other number of something. */
export function tn(n: number, one: string, more: string, values?: Values): string {
  const [single, many] = words?.[`${one}|${more}`]?.split("|") ?? [one, more];
  return fill(n === 1 ? single : many, { n: count.format(n), ...values });
}

/** A name within a sentence. German keeps the capital letter. */
export const lower = (text: string): string => (lang === "de" ? text : text.toLowerCase());

// ── what comes from Rust ──

const literal = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
/** The texts with something filled in, each as what finds it again and gets that out. */
const patterns = (): [RegExp, string][] =>
  Object.entries(rust).filter(([text]) => text.includes("{")).map(([text, translated]) => {
    const parts = text.split(/\{(\w+)\}/).map((part, i) => (i % 2 ? `(?<${part}>[\\s\\S]*?)` : literal(part)));
    return [new RegExp(`^${parts.join("")}$`), translated];
  });
let filled: [RegExp, string][] | undefined;

/** Something Rust said, which is always in English and already filled in. What isn't osu!mate's own (lazer's, Windows') stays. */
export function fromRust(text: string): string {
  if (!words) return text;
  const whole = rust[text] ?? words[text];
  if (whole) return whole;
  filled ??= patterns();
  for (const [pattern, translated] of filled) {
    const found = pattern.exec(text)?.groups;
    // what was filled in can be such a text again
    if (found) return fill(translated, Object.fromEntries(Object.entries(found).map(([name, value]) => [name, fromRust(value)])));
  }
  return text;
}

// ── another language ──

/** Changes it. It's saved first, else the settings would bring the old one back. */
export function switchLang(next: Lang, save: (lang: Lang) => Promise<void>): void {
  if (next === lang) return;
  keep(next);
  const again = (): void => location.reload();
  save(next).then(again, again);
}

/** Follows what the settings say; true if the window starts again for that. */
export function adoptLang(saved: unknown): boolean {
  if (!known(saved) || saved === lang || !keep(saved)) return false;
  location.reload();
  return true;
}
