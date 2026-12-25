/* web-maps.ts — where suggestions come from: everything on osu! (the public catalogue), or only the
 * player's own maps when they ask for that (the `onlyMine` preference, one switch for every page).
 * The catalogue is read once a ruleset, in the background. */
import { api, asApiError } from "./api";
import { Emitter } from "./emitter";
import { readCatalog, type PpMap } from "./pp-catalog";
import { store } from "./store";
import type { MapRow, Snapshot } from "./types";
import { webRows, type WebRow } from "./web-rows";

/** Why the maps are what they are. `offline`, `failed`: the library's stand in. */
export type Source = "web" | "mine" | "loading" | "offline" | "failed";

/** a catalogue came in, or couldn't */
export const webEvents = new Emitter<{ rows: number }>();

const catalogs = new Map<number, Promise<PpMap[]>>();
const rows = new Map<number, WebRow[]>();
const asked = new Set<number>();
/** when a ruleset's catalogue last failed: it isn't asked for again at once */
const failed = new Map<number, number>();
const RETRY = 5 * 60_000;
/** the window opens before tens of thousands of rows are read */
const SETTLE = 4000;

/** One ruleset's catalogue as it is, every mod's row (the PP maps page). */
export function loadCatalog(mode: number): Promise<PpMap[]> {
  let p = catalogs.get(mode);
  if (!p) {
    p = api.getPpMapData(mode).then(readCatalog);
    catalogs.set(mode, p);
    p.catch(() => catalogs.delete(mode));
  }
  return p;
}

function read(mode: number): void {
  if (asked.has(mode)) return;
  asked.add(mode);
  const go = () =>
    loadCatalog(mode)
      .then((c) => {
        rows.set(mode, webRows(c, mode));
        failed.delete(mode);
      })
      .catch((e) => {
        console.warn("[web maps]", asApiError(e).message);
        failed.set(mode, Date.now());
      })
      .finally(() => {
        asked.delete(mode);
        webEvents.emit("rows", mode);
      });
  window.setTimeout(() => void go(), Math.max(0, SETTLE - performance.now()));
}

export const onlyMine = (): boolean => store.prefs.onlyMine === true;

/** osu!'s maps in a ruleset, or why there are none; asking starts reading them. */
export function webMaps(mode: number): { source: Source; rows: WebRow[] } {
  const none = (source: Source) => ({ source, rows: [] });
  if (onlyMine() || mode < 0 || mode > 3) return none("mine");
  const have = rows.get(mode);
  if (have?.length) return { source: "web", rows: have };
  if (!store.settings?.online) return none("offline");
  if (Date.now() - (failed.get(mode) ?? 0) < RETRY) return none("failed");
  read(mode);
  return none("loading");
}

/** The same once they're read, or it's clear they won't be. */
export async function webMapsReady(mode: number): Promise<ReturnType<typeof webMaps>> {
  for (;;) {
    const now = webMaps(mode);
    if (now.source !== "loading") return now;
    await new Promise<void>((done) => {
      const off = webEvents.on("rows", () => {
        off();
        done();
      });
    });
  }
}

/** Asks again after a failure. */
export function retryWeb(): void {
  failed.clear();
}

let ownedFor: Snapshot | null = null;
const owned = new Map<number, number>();
/** The library's index of a difficulty by osu!'s id. */
export function ownedMap(beatmap: number | undefined): number | undefined {
  const snap = store.snap;
  if (!snap || !beatmap) return undefined;
  if (ownedFor !== snap) {
    ownedFor = snap;
    owned.clear();
    snap.maps.forEach((m: MapRow, i) => {
      if (m.onlineId && !m.hidden && !owned.has(m.onlineId)) owned.set(m.onlineId, i);
    });
  }
  return owned.get(beatmap);
}
