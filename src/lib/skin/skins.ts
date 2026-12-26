/* skins.ts: the skins in osu!lazer, which of them is used, and reading them. What a skin doesn't have comes
 * from others as in osu!lazer: the old kind from its classic one, argon pro's from argon, and hit sounds
 * from triangles in the end. */
import { api, builtinSkinUrl, type BuiltinSkin, fileUrl, type SkinPieces, type SkinPreview, skinPieceUrl, skinPreviewUrl } from "../api";
import { t } from "../i18n";
import { store } from "../store";
import type { SkinEntry, SkinKind, SkinList, UiPrefs } from "../types";
import { LATEST_VERSION, parseSkinIni, type SkinIni } from "./ini";
import { mix, PARTS, type Part, type Source } from "./mix";
import { SoundChain } from "./sounds";
import { FileSource } from "./textures";

/** osu!lazer's own number for argon */
export const ARGON_ID = "cffa69de-b3e3-4dee-8563-3c4f425c05d0";
const ARGON: SkinEntry = { id: ARGON_ID, name: 'osu! "argon" (2022)', creator: "team osu!", kind: "argon", protected: true };
/** the one put together here (prefs skinMix) */
export const MIX_ID = "mix";

export const NO_SKINS: SkinList = { skins: [], selected: null, classic: [], retro: [], triangles: [], argon: [], argonPro: [] };

export interface LoadedSkin {
  entry: SkinEntry;
  /** the skin and what stands in for it; none for those drawn without pictures */
  chain: FileSource[];
  own: FileSource | null;
}

/** Keeps what's loaded, but not what couldn't be. */
class Loads<T> {
  private readonly jobs = new Map<string, Promise<T>>();

  get(id: string, start: () => Promise<T>): Promise<T> {
    let job = this.jobs.get(id);
    if (!job) {
      job = start();
      this.jobs.set(id, job);
      job.catch(() => this.jobs.get(id) === job && this.jobs.delete(id));
    }
    return job;
  }

  forget(id?: string): void {
    if (id === undefined) this.jobs.clear();
    else this.jobs.delete(id);
  }
}

const lists = new Loads<SkinList>();
const loads = new Loads<LoadedSkin>();

export const loadSkinList = (): Promise<SkinList> => lists.get("", () => api.getSkins());
export const forgetSkin = (id: string): void => loads.forget(id);
/** After the library was read again: a skin may have changed. */
export function clearSkins(): void {
  lists.forget();
  loads.forget();
}

// ── which one ────────────────────────────────────────────────────────────────

/** Fast and slow maps can have a skin of their own in osu! and osu!catch, where circles look different then:
 * its name in the prefs' modeSkins. */
export function skinKind(map: { mode: number; ar: number } | undefined): string | undefined {
  if (map?.mode !== 0 && map?.mode !== 2) return undefined;
  if (map.ar >= 9.5) return `${map.mode}-high`;
  return map.ar < 8 ? `${map.mode}-low` : undefined;
}

/** The skin for a ruleset and kind of map, or the one for everything, or osu!lazer's. */
export function currentSkin(list: SkinList | null, mode?: number, kind?: string): SkinEntry {
  const { modeSkins, playfieldSkin, skinMix } = store.prefs;
  const own = [kind, mode?.toString()].map((key) => (key === undefined || mode === undefined ? undefined : modeSkins?.[key]));
  // a pick that isn't there any more counts as none
  for (const id of [...own, playfieldSkin, list?.selected, ARGON_ID]) {
    if (id === MIX_ID && skinMix) return { id: MIX_ID, name: t("Your mix"), creator: "", kind: "legacy", protected: false };
    const skin = list?.skins.find((entry) => entry.id === id);
    if (skin) return skin;
  }
  return ARGON;
}

// ── reading them ─────────────────────────────────────────────────────────────

const DRAWN: readonly SkinKind[] = ["argon", "argon-pro", "triangles"];
const LISTS = { classic: "classic", retro: "retro", triangles: "triangles", argon: "argon", "argon-pro": "argonPro" } as const satisfies Record<BuiltinSkin, keyof SkinList>;

type Files = (readonly [name: string, url: string])[];
const iniOf = (files: Files): string | undefined => files.find(([name]) => name.toLowerCase() === "skin.ini")?.[1];

async function text(url: string | undefined): Promise<string | null> {
  if (!url) return null;
  const answer = await fetch(url).catch(() => null);
  return answer?.ok ? new TextDecoder().decode(await answer.arrayBuffer()) : null;
}

/** One of osu!lazer's own; null if this computer's doesn't have its files. */
async function builtin(list: SkinList, skin: BuiltinSkin): Promise<FileSource | null> {
  const files: Files = (list[LISTS[skin]] ?? []).map((name) => [name, builtinSkinUrl(skin, name)]);
  if (!files.length) return null;
  const ini = skin === "retro" ? await text(iniOf(files)) : null;
  return new FileSource(files, ini === null ? null : parseSkinIni(ini), skin === "classic" ? LATEST_VERSION : undefined);
}

async function sourceOf(id: string): Promise<Source> {
  const files = await api.getSkinFiles(id);
  const hash = iniOf(files);
  return { files, ini: (await text(hash && fileUrl(hash))) ?? "" };
}

/** A skin put together from others. */
export async function buildMix(picks: NonNullable<UiPrefs["skinMix"]>, name: string): Promise<Source> {
  const own = PARTS.filter((part) => picks[part] && picks[part] !== picks.base);
  const [base, ...parts] = await Promise.all([picks.base, ...own.map((part) => picks[part])].map(sourceOf));
  return mix(base, Object.fromEntries(own.map((part, i) => [part, parts[i]])) as Partial<Record<Part, Source>>, name);
}

async function ownFiles(entry: SkinEntry, list: SkinList): Promise<FileSource | null> {
  if (entry.kind === "retro") return builtin(list, "retro");
  const { files, ini } = entry.id === MIX_ID ? await buildMix(store.prefs.skinMix!, entry.name) : await sourceOf(entry.id);
  // a skin without a skin.ini is a new one, one that doesn't say its version an old one
  return new FileSource(files.map(([name, hash]) => [name, fileUrl(hash)] as const), ini ? parseSkinIni(ini) : null);
}

export function loadSkin(entry: SkinEntry, list: SkinList): Promise<LoadedSkin> {
  return loads.get(entry.id, async () => {
    if (DRAWN.includes(entry.kind)) return { entry, chain: [], own: null };
    const classic = await builtin(list, "classic");
    if (entry.kind === "classic") return { entry, chain: classic ? [classic] : [], own: classic };
    const own = await ownFiles(entry, list);
    return { entry, chain: [own, classic].filter((source) => source !== null), own };
  });
}

export async function loadSkinSounds(entry: SkinEntry, list: SkinList): Promise<SoundChain> {
  const drawn = DRAWN.includes(entry.kind);
  const argon = entry.kind.startsWith("argon");
  const names: BuiltinSkin[] = entry.kind === "argon-pro" ? ["argon-pro", "argon"] : argon ? ["argon"] : [];
  const chain = drawn ? await Promise.all(names.map((name) => builtin(list, name))) : (await loadSkin(entry, list)).chain;
  return withTriangles(chain, list, argon);
}

async function withTriangles(chain: readonly (FileSource | null)[], list: SkinList, argon = false): Promise<SoundChain> {
  const own = chain.filter((source) => source !== null);
  const last = await builtin(list, "triangles");
  return new SoundChain(last ? [...own, last] : own, argon ? 0 : own.length, argon);
}

// ── skins from the web, before they're downloaded ────────────────────────────

/** what a preview calls the settings it has, by section */
const PREVIEWED = {
  General: { CursorExpand: "cursorExpand", CursorRotate: "cursorRotate", CursorCentre: "cursorCentre", AllowSliderBallTint: "allowSliderBallTint", SliderBallFlip: "sliderBallFlip", HitCircleOverlayAboveNumber: "hitCircleOverlayAboveNumber", AnimationFramerate: "animationFramerate" },
  Fonts: { HitCircleOverlap: "hitCircleOverlap" },
};

/** A preview's settings as a skin.ini would have them. */
function previewIni({ files, ini }: SkinPreview): SkinIni {
  const given = ini ?? {};
  const written = (section: keyof typeof PREVIEWED): string[] =>
    Object.entries(PREVIEWED[section]).flatMap(([name, key]) => {
      const value = given[key] ?? null;
      return value === null ? [] : [`${name}: ${typeof value === "boolean" ? Number(value) : value}`];
    });
  const colour = (name: string, value: unknown): string[] => (Array.isArray(value) && value.length >= 3 ? [`${name}: ${value.slice(0, 3).join()}`] : []);
  // its numbers have the usual name, unless there are some with the skin's own
  const prefix = given.hitCirclePrefix;
  const named = typeof prefix === "string" && files.some(([name]) => name.replace(/(@2x)?\.\w+$/, "") === `${prefix}-1`);
  const combo = Array.isArray(given.combo) ? given.combo : [];
  return parseSkinIni(
    [
      `[General]\nVersion: ${given.version ?? 2.5}`,
      ...written("General"),
      `[Fonts]\nHitCirclePrefix: ${named ? prefix : "default"}`,
      ...written("Fonts"),
      "[Colours]",
      ...combo.flatMap((value, i) => colour(`Combo${i + 1}`, value)),
      ...colour("SliderBorder", given.sliderBorder),
      ...colour("SliderTrackOverride", given.sliderTrackOverride),
    ].join("\n"),
  );
}

export async function loadPreviewSkin({ slug, name, creator }: { slug: string; name: string; creator: string }, preview: SkinPreview, list: SkinList): Promise<LoadedSkin> {
  const own = new FileSource(preview.files.map(([file, saved]) => [file, skinPreviewUrl(slug, saved)] as const), previewIni(preview));
  const classic = await builtin(list, "classic");
  return { entry: { id: `preview:${slug}`, name, creator, kind: "legacy", protected: false }, chain: classic ? [own, classic] : [own], own };
}

/** The same out of a skin's own files for one ruleset; `as` tells it from its others. */
export async function loadPieces({ slug, name, creator }: { slug: string; name: string; creator: string }, { key, files, ini }: SkinPieces, as: string, list: SkinList): Promise<LoadedSkin> {
  const own = new FileSource(files.map(([file, saved]) => [file, skinPieceUrl(key, saved)] as const), ini ? parseSkinIni(ini) : null);
  const classic = await builtin(list, "classic");
  return { entry: { id: `preview:${slug}:${as}`, name, creator, kind: "legacy", protected: false }, chain: classic ? [own, classic] : [own], own };
}

export const previewSounds = ({ chain }: LoadedSkin, list: SkinList): Promise<SoundChain> => withTriangles(chain, list);
