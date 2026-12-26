/* changelog.ts: what's new in each version, from changelog.json, which is also where a release's notes come from.
 * After an update it's shown once. */
import data from "./changelog.json";
import { lang } from "./i18n";

export interface ChangelogEntry {
  version: string;
  date: string;
  en: string[];
  de: string[];
}
/** The newest first. */
export const CHANGELOG: ChangelogEntry[] = data;
export const linesOf = (entry: ChangelogEntry): string[] => (entry[lang].length ? entry[lang] : entry.en);

/** Below 0 if `a` is older than `b`: 1.3.9 is than 1.3.10. */
export function compareVersions(a: string, b: string): number {
  const [left, right] = [a, b].map((version) => version.split(".").map(Number));
  const at = Array.from({ length: Math.max(left.length, right.length) }).findIndex((_, i) => (left[i] ?? 0) !== (right[i] ?? 0));
  return at < 0 ? 0 : Math.sign((left[at] ?? 0) - (right[at] ?? 0));
}

/** After one version until another. */
export const entriesSince = (seen: string, current: string, all: ChangelogEntry[] = CHANGELOG): ChangelogEntry[] =>
  all.filter(({ version }) => compareVersions(version, seen) > 0 && compareVersions(version, current) <= 0);

/** where the version that ran last is kept */
const LAST = "osu-mate.seenVersion";

/** What there is to show at this start. `known`: osu!mate was used before, even if no version was kept. */
export function newSinceLastRun(current: string, known: boolean): ChangelogEntry[] {
  let last: string | null = null;
  try {
    last = localStorage.getItem(LAST);
    localStorage.setItem(LAST, current);
  } catch {
    // then it's shown again the next time
  }
  if (last) return entriesSince(last, current);
  return known ? CHANGELOG.filter(({ version }) => version === current) : [];
}
