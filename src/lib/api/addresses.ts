/* addresses.ts: where files are: osu!mate's own (Rust serves them under osumate://localhost/), and osu!'s site. */
import { call } from "./bridge";

export const isTauri = "__TAURI_INTERNALS__" in window;
const system = navigator.userAgent;
export const isMac = system.includes("Mac OS");
export const isLinux = system.includes("Linux") && !system.includes("Android");

/** the preview in a browser has a server of its own for this */
const preview = (window as { __OSUMATE_BASE__?: string }).__OSUMATE_BASE__;
/** Windows writes such addresses in a way of its own */
const BASE = preview ?? (system.includes("Windows") ? "http://osumate.localhost/" : "osumate://localhost/");
const name = encodeURIComponent;

export const appUrl = (path: string): string => BASE + path;
export const fileUrl = (hash: string): string => appUrl(`file/${hash}`);
export const thumbUrl = (hash: string, width: number): string => appUrl(`thumb/${width}/${hash}`);

/** On Linux sound can't be played from these addresses. There's a small server for it (media_server.rs), and
 * until that's there, or if it isn't, the player has to load the whole song first. */
export const mediaFromMemory = isLinux && !preview;
let songs: string | null = null;
if (mediaFromMemory) call<string | null>("media_base").then((base) => (songs = base), () => {});
export const mediaUrl = (hash: string): string | null => songs && `${songs}file/${hash}`;

/** A skin on the web, and a look at it before it's downloaded. `ini` is its skin.ini as the site reads it. */
export interface CatalogSkin {
  slug: string;
  name: string;
  creator: string;
  preview?: string;
  uses?: number;
  /** at osuskins.net */
  downloads?: number;
  modes: string[];
  playable: boolean;
  /** "anime", "minimalistic", "game" and so on */
  styles: string[];
  /** "16:9" and so on, or "all" */
  ratios: string[];
}
/** What to look for in the skins of all sites; what's empty doesn't matter. */
export interface SkinWish {
  query: string;
  mode: string;
  site: string;
  style: string;
  ratio: string;
  good: string;
  newest: boolean;
}
/** What one ruleset needs of a skin. */
/** One on this PC; its slug holds until the app closes. */
export interface SkinFile {
  slug: string;
  name: string;
  creator: string;
  modes: string[];
}
export interface SkinPieces {
  key: string;
  /** [name in the skin, file]; empty if it has nothing of its own there */
  files: [string, string][];
  /** the skin.ini */
  ini: string;
  keys: number;
  /** false: it can only be downloaded on a page */
  found: boolean;
}
export interface SkinPreview {
  /** [name in the skin, file] */
  files: [string, string][];
  ini: Record<string, unknown> | null;
}
export const skinPreviewUrl = (slug: string, file: string): string => appUrl(`skin-preview/${slug}/${name(file)}`);
export const skinPieceUrl = (key: string, file: string): string => appUrl(`skin-piece/${key}/${name(file)}`);
/** osu!lazer's own */
export type BuiltinSkin = "classic" | "retro" | "triangles" | "argon" | "argon-pro";
export const builtinSkinUrl = (skin: BuiltinSkin, file: string): string => appUrl(`skin/${skin}/${name(file)}`);

const SITE = "https://osu.ppy.sh";
export const osuSetUrl = (set: number): string => `${SITE}/beatmapsets/${set}`;
export const osuMapUrl = (set: number, map: number, mode: number): string => `${osuSetUrl(set)}#${["osu", "taiko", "fruits", "mania"][mode] ?? "osu"}/${map}`;
export const osuScoreUrl = (score: number): string => `${SITE}/scores/${score}`;
export const osuCoverUrl = (set: number): string => `https://assets.ppy.sh/beatmaps/${set}/covers/list@2x.jpg`;
/** Opens it in the game: there it shows the map's page, from which one goes to it in song select. */
export const osuGameUrl = (set: number, map?: number | null): string => (map ? `osu://b/${map}` : `osu://s/${set}`);
