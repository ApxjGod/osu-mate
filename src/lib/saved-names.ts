/* saved-names.ts: everything the window keeps in localStorage begins with "osu-mate". Up to 1.7.1 it began with
 * another word: that's replaced once, before anything reads it (lib/i18n imports this first). */
const OLD = /^(?!osu)[a-z]+(?=[.-])/;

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
