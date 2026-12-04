export interface ViewedMap { id: number; title: string; artist: string; creator?: string; difficultyId?: number; at: number }
export interface ViewedSkin { slug: string; name: string; creator: string; preview?: string; at: number }
const MAPS = "osu-mate:browse:recent-maps:v1";
const SKINS = "osu-mate:browse:recent-skins:v1";
const SKIN_COLLECTION = "osu-mate:browse:skin-collection:v1";
const FILTERS = "osu-mate:browse:filters:v1";
const SKIN_FILTERS = "osu-mate:browse:skin-filters:v1";
const PP_FILTERS = "osu-mate:pp:filters:v1";
function read<T>(key: string, fallback: T): T {
  try { const value = localStorage.getItem(key); return value ? JSON.parse(value) as T : fallback; } catch { return fallback; }
}
function write(key: string, value: unknown): void { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* browser storage may be disabled or full */ } }
export function recentMaps(): ViewedMap[] { return read<ViewedMap[]>(MAPS, []); }
export function rememberMap(row: Omit<ViewedMap, "at">): void {
  const rows = recentMaps().filter((x) => x.id !== row.id);
  rows.unshift({ ...row, at: Date.now() }); write(MAPS, rows.slice(0, 20));
}
export function recentSkins(): ViewedSkin[] { return read<ViewedSkin[]>(SKINS, []); }
export function rememberSkin(row: Omit<ViewedSkin, "at">): void {
  const rows = recentSkins().filter((x) => x.slug !== row.slug);
  rows.unshift({ ...row, at: Date.now() }); write(SKINS, rows.slice(0, 20));
}
export function skinCollection(): ViewedSkin[] { return read<ViewedSkin[]>(SKIN_COLLECTION, []); }
export function toggleSkinCollection(row: Omit<ViewedSkin, "at">): boolean {
  const rows = skinCollection();
  const at = rows.findIndex((x) => x.slug === row.slug);
  if (at >= 0) { rows.splice(at, 1); write(SKIN_COLLECTION, rows); return false; }
  rows.unshift({ ...row, at: Date.now() }); write(SKIN_COLLECTION, rows.slice(0, 100)); return true;
}
export function browseFilters<T>(fallback: T): T { return read(FILTERS, fallback); }
export function saveBrowseFilters(value: unknown): void { write(FILTERS, value); }
export function skinFilters<T>(fallback: T): T { return read(SKIN_FILTERS, fallback); }
export function saveSkinFilters(value: unknown): void { write(SKIN_FILTERS, value); }
export function ppFilters<T>(fallback: T): T { return read(PP_FILTERS, fallback); }
export function savePpFilters(value: unknown): void { write(PP_FILTERS, value); }
