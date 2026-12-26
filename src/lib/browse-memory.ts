/* browse-memory.ts: what Browse and PP Maps remember on this PC: how one searched, what was looked at, the skins
 * that were put aside. */

export interface ViewedMap {
  id: number;
  title: string;
  artist: string;
  creator?: string;
  difficultyId?: number;
  /** unix ms */
  at: number;
}
export interface ViewedSkin {
  slug: string;
  name: string;
  creator: string;
  preview?: string;
  at: number;
}

/** Something kept as JSON; whatever goes wrong with that, the page works without it. */
function shelf<T>(name: string, empty: T) {
  const key = `osu-mate:${name}:v1`;
  return {
    read(): T {
      try {
        return (JSON.parse(localStorage.getItem(key) ?? "null") as T | null) ?? empty;
      } catch {
        return empty;
      }
    },
    write(value: T): void {
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch {
        // there's no room, or it isn't allowed
      }
    },
  };
}

/** A list with the newest first, in which everything is once. */
function trail<T extends { at: number }>(name: string, most: number, id: (thing: Omit<T, "at">) => unknown) {
  const { read, write } = shelf<T[]>(name, []);
  const without = (thing: Omit<T, "at">): T[] => read().filter((other) => id(other) !== id(thing));
  return {
    read,
    has: (thing: Omit<T, "at">): boolean => read().some((other) => id(other) === id(thing)),
    add: (thing: Omit<T, "at">): void => write([{ ...thing, at: Date.now() } as T, ...without(thing)].slice(0, most)),
    drop: (thing: Omit<T, "at">): void => write(without(thing)),
  };
}

const maps = trail<ViewedMap>("browse:recent-maps", 20, ({ id }) => id);
const skins = trail<ViewedSkin>("browse:recent-skins", 20, ({ slug }) => slug);
const aside = trail<ViewedSkin>("browse:skin-collection", 100, ({ slug }) => slug);

export const recentMaps = maps.read;
export const rememberMap = maps.add;
export const recentSkins = skins.read;
export const rememberSkin = skins.add;
export const skinCollection = aside.read;
/** True if it's in the collection now. */
export function toggleSkinCollection(skin: Omit<ViewedSkin, "at">): boolean {
  const add = !aside.has(skin);
  (add ? aside.add : aside.drop)(skin);
  return add;
}

const searches = { maps: shelf<unknown>("browse:filters", null), skins: shelf<unknown>("browse:skin-filters", null), pp: shelf<unknown>("pp:filters", null) };
export const lastSearch = <T>(of: keyof typeof searches): Partial<T> => (searches[of].read() ?? {}) as Partial<T>;
export const keepSearch = (of: keyof typeof searches, value: unknown): void => searches[of].write(value);
