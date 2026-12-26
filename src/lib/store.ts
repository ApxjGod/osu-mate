/* store.ts: what the whole app knows: the library, the settings, and what's going on with them. */
import { api } from "./api";
import { Emitter } from "./emitter";
import { DEFAULT_HUD_PREFS } from "./hud-layout";
import { buildIndex, type LibIndex } from "./search";
import type { LibraryStatus, ScanProgress, Settings, Snapshot, UiPrefs, VisPrefs } from "./types";

export { Emitter };

/** ms after a setting was changed until it's written: a slider changes many times */
const SETTLED = 400;

export const DEFAULT_ACCENT = "#8b7cff";
const VISUALIZER: VisPrefs = {
  style: "stage", colors: "cover", own: 0, background: "blur", blur: 0.4, dim: 0.55,
  bars: 64, mirror: true, reaction: 0.7, sensitivity: 0.5, pulse: 0.6, offset: 0, kiai: true, flashes: "soft",
  title: true, video: true, storyboard: true, react: true, stats: true,
};

/** Everything as it is before anybody changed it. */
export const DEFAULT_PREFS: UiPrefs = {
  // looks
  theme: "dark", accentMode: "dynamic", accent: DEFAULT_ACCENT, ambient: true, reduceMotion: false, unicode: false,
  // the library
  mode: -1, keys: [], layout: "grid", coverSize: "medium", sort: "added", sortDesc: true,
  // the music
  volume: 0.6, shuffle: true, repeat: "off", skipSilence: true, fadeIn: 0, fadeOut: 0, fullscreenMode: "visual", visualizer: VISUALIZER,
  // the playfield
  scrollSpeed: null, playfieldSkin: null, modeSkins: {}, hitsoundVolume: 0.6, fieldCover: 0.26, fieldSide: true,
  // next to osu!
  launchClient: "lazer", scoreAuto: true, followOsu: false, followSelect: true, tosuAutostart: true, companion: false, companionPool: null,
  discord: true, discordPulse: true, heart: { id: null, name: null },
  obs: {
    serve: false, connect: false, host: "127.0.0.1", port: 4455, sessionFrom: 0, hud: DEFAULT_HUD_PREFS, keys: false,
    scenes: { on: false, select: "", play: "", results: "", closed: "" },
    clips: { on: false, fc: true, best: true, close: true, marker: false, rename: true },
  },
  skillsLeftOut: {},
  // what was done once
  defaultsApplied: false, pingNoticed: false,
};

interface Store {
  snap: Snapshot | null;
  /** what the search goes through, made from `snap` */
  index: LibIndex | null;
  status: LibraryStatus | null;
  /** how far reading the library in is */
  scan: ScanProgress | null;
  settings: Settings | null;
  prefs: UiPrefs;
}
export const store: Store = { snap: null, index: null, status: null, scan: null, settings: null, prefs: { ...DEFAULT_PREFS } };

export const events = new Emitter<{
  library: Snapshot;
  status: LibraryStatus;
  scan: ScanProgress | null;
  /** only what was changed */
  prefs: Partial<UiPrefs>;
  /** beatmaps are being put into osu!, or not any more */
  importing: boolean;
  /** somebody wants the library searched for this */
  search: string;
}>();

// ── the library ──

export function setSnapshot(library: Snapshot): void {
  Object.assign(store, { snap: library, index: buildIndex(library) });
  events.emit("library", library);
}
export const reloadLibrary = async (): Promise<void> => setSnapshot(await api.getLibrary());

export async function refreshStatus(): Promise<LibraryStatus> {
  store.status = await api.libraryStatus();
  events.emit("status", store.status);
  return store.status;
}

// ── the settings ──

export function loadPrefs(settings: Settings): void {
  const saved = settings.ui ?? {};
  store.settings = settings;
  store.prefs = { ...DEFAULT_PREFS, ...saved };
  // settings from versions that had other choices
  const used = Object.keys(saved).length > 0;
  if (used && !saved.visualizer) store.prefs.visualizer = { ...VISUALIZER, style: "spectrum" };
  if (!["grid", "wall", "list"].includes(store.prefs.layout)) store.prefs.layout = "list";
  // the player is on the screen before this is read
  events.emit("prefs", { volume: store.prefs.volume });
}

let unsaved: Partial<UiPrefs> = {};
let timer: ReturnType<typeof setTimeout> | undefined;

/** Changes settings: at once for everybody, on disk when it has settled. */
export function setPrefs(changes: Partial<UiPrefs>): void {
  Object.assign(store.prefs, changes);
  unsaved = { ...unsaved, ...changes };
  clearTimeout(timer);
  timer = setTimeout(() => void flushPrefs(), SETTLED);
  events.emit("prefs", changes);
}

/** Writes them now, for when the window is about to go. */
export async function flushPrefs(): Promise<void> {
  clearTimeout(timer);
  if (!Object.keys(unsaved).length) return;
  const ui = unsaved;
  unsaved = {};
  try {
    store.settings = await api.updateSettings({ ui });
  } catch (error) {
    console.warn("[settings] not saved:", error);
  }
}
