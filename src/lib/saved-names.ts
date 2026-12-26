/* saved-names.ts: what the window keeps in localStorage had other names up to 1.7.1. Moved to the
 * new ones once, before anything reads them (lib/i18n imports this first). */
const OLD = /^fumen(?=[.-])/;

export function moveSaved(store: Storage): void {
  for (const key of Array.from({ length: store.length }, (_, i) => store.key(i)!)) {
    if (!OLD.test(key)) continue;
    const next = key.replace(OLD, "osu-mate");
    if (store.getItem(next) === null) store.setItem(next, store.getItem(key)!);
    store.removeItem(key);
  }
}

try {
  moveSaved(localStorage);
} catch {
  // no storage here, or it's full: the defaults then
}
