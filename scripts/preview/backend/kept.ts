/* kept.ts: what the preview remembers between visits, all under one name in the browser's storage. How it
 * should act is in there too; change it from the console, e.g. preview.osu = "running". */

export interface Ways {
  /** osu!lazer: closed, running, or too new to import into */
  osu: "closed" | "running" | "untested";
  /** no mirror answers */
  offline: boolean;
  /** a version there's an update to */
  update: string | null;
  /** nothing was read from osu! yet */
  fresh: boolean;
}

const KEY = "osu-mate-preview";
const all = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>;
const save = (): void => localStorage.setItem(KEY, JSON.stringify(all));

/** One thing that's kept. */
export function kept<T>(name: string, first: T): { get(): T; set(value: T): void } {
  return {
    get: () => structuredClone((all[name] as T | undefined) ?? first),
    set(value) {
      all[name] = value;
      save();
    },
  };
}

const USUAL: Ways = { osu: "closed", offline: false, update: null, fresh: false };
export const ways = new Proxy(USUAL, {
  get: (usual, name: keyof Ways) => (all.ways as Partial<Ways> | undefined)?.[name] ?? usual[name],
  set(_, name: string, value) {
    all.ways = { ...(all.ways as object), [name]: value };
    save();
    return true;
  },
});
Object.assign(window, { preview: ways });

export const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
export const newId = (): string => Math.random().toString(16).slice(2);
export function fail(code: string, message: string): never {
  throw { code, message };
}

/** What a command gets, and what it does. */
export type Args = Record<string, any>;
export type Commands = Record<string, (args: Args) => unknown>;
