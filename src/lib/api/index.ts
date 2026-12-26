/* Everything Rust does for the window, by what it's about. What each command does is written where it is, in src-tauri/src. */
import type { Attempt } from "../attempts";
import type { Activity } from "../discord-activity";
import type { CompanionAt } from "../companion";
import type { ComparedChart, Comparison } from "../compare";
import type { Goal } from "../goals";
import type { HeartDevice } from "../heart";
import type { HeartTry } from "../heart-stats";
import { fromRust } from "../i18n";
import type { Match, MatchPatch } from "../matches";
import type { ChartMods } from "../mods";
import type { PracticeWish, OsuPractice } from "../osu-practice";
import type { OsuStandardComparison, OsuStandardPlay, OsuStandardResult } from "../osu-standard";
import type { Pool, PoolKind } from "../pools";
import type { SitTry } from "../sittings";
import type {
  CareReport, ChartData, ChartSounds, CollectionPick, CollectorCollection, DanRating, DeletedCollection, Friend, History, ImportProgress, ImportSummary,
  LazerImportStatus, LazerInstall, LibraryStatus, LivePlay, MapInfo, Mapper, MapStoryboard, MapVideo, FoundSet, MirrorPage, MirrorQuery, Msd, OnlineReplayEntry, OsuAccount,
  OtherScore, OwnCollection, PlayedFound, PoolChoice, PoolRow, PpHits, PpSheet, ProfileExtras, RepairSummary, ReplayData, ReplayEntry, ScanProgress, Settings,
  SkinList, Snapshot, StableInstall, SyncSummary,
} from "../types";
import type { CatalogSkin, SkinFile, SkinPieces, SkinPreview, SkinWish } from "./addresses";
import { call, hears, read } from "./bridge";

export * from "./addresses";
export { asApiError } from "./bridge";

type Client = "lazer" | "stable";
/** A dialog to open or save a file is Rust's, with these words in it. If it's cancelled the answer is null. */
type Chosen<T> = Promise<T | null>;

const settings = {
  getSettings: () => call<Settings>("get_settings"),
  updateSettings: (patch: Partial<Settings>) => call<Settings>("update_settings", { patch }),
  /** Accepts the terms for what's online, or not. Without them there's no login either. */
  setOnline: (on: boolean) => call<Settings>("set_online", { on }),
  /** things to remember that aren't settings (lib/kept) */
  getKept: () => call<Record<string, unknown>>("get_kept"),
  setKept: (key: string, value: unknown) => call<void>("set_kept", { key, value }),
  saveBackup: (title: string, filter: string, name: string): Chosen<string> => call("save_backup", { title, filter, name }),
  restoreBackup: (title: string, filter: string): Chosen<{ added: number; made: number }> => call("restore_backup", { title, filter }),
};

const library = {
  // what's in a folder, or null if it isn't the right one
  inspectLazerPath: (path: string) => call<LazerInstall | null>("inspect_lazer_path", { path }),
  inspectLazerApp: (path: string) => call<{ path: string; version: string } | null>("inspect_lazer_app", { path }),
  inspectStablePath: (path: string) => call<StableInstall | null>("inspect_stable_path", { path }),
  libraryStatus: () => call<LibraryStatus>("library_status"),
  scanLibrary: () => call<Record<"sets" | "maps" | "scores" | "collections", number>>("scan_library"),
  getLibrary: () => read<Snapshot>("get_library"),
  libraryCare: () => call<CareReport>("library_care"),
  /** They're gone for good when osu!lazer starts the next time. */
  deleteSetsInLazer: (ids: string[]) => call<{ deleted: number; skipped: number }>("delete_sets_in_lazer", { ids }),
  mapByMd5: (md5: string) => call<string | null>("map_by_md5", { md5 }),
};

const charts = {
  getChart: (id: string, mods: ChartMods | null = null) => read<ChartData>("get_chart", { id, mods }),
  getHitsounds: (id: string) => call<ChartSounds>("get_hitsounds", { id }),
  mapVideo: (id: string) => call<MapVideo | null>("map_video", { id }),
  mapStoryboard: (id: string) => call<MapStoryboard | null>("map_storyboard", { id }),
  getPp: (id: string, mods: string[], rate: number, plays: PpHits[]) => call<PpSheet>("get_pp", { id, mods, rate, plays }),
  getDan: (id: string, rate: number) => call<DanRating | null>("get_dan", { id, rate }),
  getMsd: (id: string, rate: number) => call<Msd | null>("get_msd", { id, rate }),
  /** For every map with so many keys: at 0.7×, 0.8× … 2×, [overall, the skills]. */
  msdRates: (keys: number) => read<Record<string, number[][]>>("msd_rates", { keys }),
};

const replays = {
  replaysForMap: (id: string) => call<ReplayEntry[]>("replays_for_map", { id }),
  getReplay: (id: string) => call<ReplayData>("get_replay", { id }),
  onlineReplaysForMap: (id: string) => call<OnlineReplayEntry[]>("online_replays_for_map", { id }),
  getOnlineReplay: (id: number) => call<ReplayData>("get_online_replay", { id }),
  livePlays: (since: number) => call<LivePlay[]>("live_plays", { since }),
  livePlay: (id: string) => call<LivePlay | null>("live_play", { id }),
  liveReplay: (id: string) => call<ReplayData>("live_replay", { id }),
};

/** osu!mate's own collections. Maps are the library's ids; what's counted is how many it changed. */
const collections = {
  getCollections: () => call<OwnCollection[]>("get_collections"),
  createCollection: (name: string, maps: string[] = []) => call<string>("create_collection", { name, maps }),
  createSmartCollection: (name: string, query: string) => call<string>("create_smart_collection", { name, query }),
  copyLazerCollection: (id: string, name: string) => call<string>("copy_lazer_collection", { id, name }),
  duplicateCollection: (id: string, name: string) => call<string>("duplicate_collection", { id, name }),
  combineCollections: (picks: CollectionPick[], name: string) => call<string>("combine_collections", { picks, name }),
  renameCollection: (id: string, name: string) => call<void>("rename_collection", { id, name }),
  setCollectionQuery: (id: string, query: string) => call<void>("set_collection_query", { id, query }),
  arrangeCollections: (order: string[]) => call<void>("arrange_collections", { order }),
  addToCollection: (id: string, maps: string[]) => call<number>("add_to_collection", { id, maps }),
  removeFromCollection: (id: string, maps: string[]) => call<number>("remove_from_collection", { id, maps }),
  deleteCollection: (id: string) => call<DeletedCollection>("delete_collection", { id }),
  bringBackCollection: (was: DeletedCollection) => call<void>("bring_back_collection", { was }),
  putCollectionsIntoLazer: (picks: CollectionPick[]) => call<{ created: number; updated: number }>("put_collections_into_lazer", { picks }),
  saveCollectionDb: (title: string, filter: string, picks: CollectionPick[]): Chosen<number> => call("save_collection_db", { title, filter, picks }),
  getCollectorCollection: (id: number) => call<CollectorCollection>("get_collector_collection", { id }),
};

const beatmaps = {
  searchMirrors: (query: MirrorQuery) => call<MirrorPage>("search_mirrors", { query }),
  /** A set that isn't in the library, by its number or a difficulty's. */
  findSet: (set: number | null, beatmap: number | null) => call<FoundSet>("find_set", { set, beatmap }),
  /** Sets the player played that osu!lazer doesn't have. */
  findPlayedSets: () => call<PlayedFound>("find_played_sets"),
  lazerImportStatus: async (): Promise<LazerImportStatus> => {
    const status = await call<LazerImportStatus>("lazer_import_status");
    return { ...status, message: status.message && fromRust(status.message) };
  },
  /** Downloads what osu! links lead to and puts it into osu!. */
  importBeatmaps: async (links: string[], target: Client = "lazer"): Promise<ImportSummary> => {
    const summary = await call<ImportSummary>("import_beatmaps", { links, target });
    return { ...summary, stopped: summary.stopped && fromRust(summary.stopped) };
  },
  /** Finishes only what's on its way into osu! already. */
  cancelImport: () => call<void>("cancel_import"),
  repairLazerSets: () => call<RepairSummary>("repair_lazer_sets"),
  getPpMapData: (mode: number) => call<Record<"diffs" | "sets", string>>("get_pp_map_data", { mode }),
};

const skins = {
  getSkins: () => call<SkinList>("get_skins"),
  /** [name, hash] */
  getSkinFiles: (id: string) => read<[string, string][]>("get_skin_files", { id }),
  saveSkin: (title: string, filter: string, name: string, files: [string, string][], ini: string, toOsu: boolean): Chosen<string> =>
    call("save_skin", { title, filter, name, files, ini, toOsu }),
  addSkinFile: (title: string, filter: string): Chosen<string> => call("add_skin_file", { title, filter }),
  searchSkinCatalog: (wanted: SkinWish) => call<{ skins: CatalogSkin[]; missing: string[] }>("search_skin_catalog", { wanted }),
  skinPreview: (slug: string) => call<SkinPreview>("skin_preview", { slug }),
  /** `keys`: null for those the skin is made for; `card`: only as much as a small picture needs */
  skinPieces: (slug: string, mode: number, keys: number | null, card: boolean) => call<SkinPieces>("skin_pieces", { slug, mode, keys, card }),
  /** A skin file from this PC, to try. */
  openSkinFile: (title: string, filter: string): Chosen<SkinFile> => call("open_skin_file", { title, filter }),
  /** Into osu! or the downloads; "page" if there's only a page to get it from. */
  getSkin: (slug: string, name: string, toOsu: boolean) => call<{ to: "osu" | "file" | "page"; name: string }>("get_skin", { slug, name, toOsu }),
};

const account = {
  /** Who was logged in last, without asking osu!. */
  osuAccount: () => call<OsuAccount | null>("osu_account"),
  osuRefreshAccount: () => call<OsuAccount | null>("osu_refresh_account"),
  /** Takes until the player is through with it in the browser. */
  osuLogin: () => call<OsuAccount>("osu_login"),
  osuLoginCancel: () => call<void>("osu_login_cancel"),
  osuLogout: () => call<void>("osu_logout"),
  getHistory: () => read<History>("get_history"),
  syncOsuScores: () => call<SyncSummary>("sync_osu_scores"),
  /** Those on one map; how many are new. */
  syncMapScores: (beatmapId: number, modes: number[]) => call<number>("sync_map_scores", { beatmapId, modes }),
  getProfileExtras: (mode: string) => call<ProfileExtras>("get_profile_extras", { mode }),
};

const others = {
  osuFriend: (who: string, mode: string) => call<Friend>("osu_friend", { who, mode }),
  osuMapper: (who: string) => call<Mapper>("osu_mapper", { who }),
  osuBeatmap: (id: number) => call<MapInfo>("osu_beatmap", { id }),
  osuUserScore: (beatmap: number, user: number, mode: string) => call<OtherScore | null>("osu_user_score", { beatmap, user, mode }),
  /** Who's there on the ranking; null further down than osu! lists. */
  osuPlace: (mode: string, at: { pp?: number; rank?: number }) => call<{ pp: number; rank: number } | null>("osu_place", { mode, ...at }),
  comparePlayer: (name: string) => call<Comparison>("compare_player", { name }),
  compareOsuStandard: (name: string) => call<OsuStandardComparison>("compare_osu_standard", { name }),
  cancelCompare: () => call<void>("cancel_compare"),
  /** By osu!'s numbers, as those of another player are rated. */
  rateCharts: (beatmaps: number[]) => call<ComparedChart[]>("rate_charts", { beatmaps }),
};

const training = {
  getGoals: () => call<Goal[]>("get_goals"),
  putGoal: (goal: Goal) => call<void>("put_goal", { goal }),
  deleteGoal: (id: string) => call<void>("delete_goal", { id }),
  osuStandard: (plays: OsuStandardPlay[]) => call<OsuStandardResult>("osu_standard", { plays }),
  osuRecommendations: (wish: PracticeWish) => call<OsuPractice>("osu_recommendations", { wish }),
  saveAttempt: (attempt: Attempt) => call<number>("save_attempt", { attempt }),
  attemptsForMap: (md5: string, limit?: number) => call<Attempt[]>("attempts_for_map", { md5, limit }),
  attemptsSince: (since: number) => call<Attempt[]>("attempts_since", { since }),
  triesBetween: (from: number, to: number) => call<SitTry[]>("tries_between", { from, to }),
  heartTries: () => call<HeartTry[]>("heart_tries"),
};

const tournaments = {
  getPools: () => call<Pool[]>("get_pools"),
  createPool: (name: string, mode: number, keys: number | null, categories: PoolKind[]) => call<string>("create_pool", { name, mode, keys, categories }),
  updatePool: (id: string, patch: Partial<Pick<Pool, "name" | "categories" | "note">>) => call<void>("update_pool", { id, patch }),
  deletePool: (id: string) => call<void>("delete_pool", { id }),
  setPoolSlot: (id: string, slot: string, map: string) => call<void>("set_pool_slot", { id, slot, map }),
  /** A map by a link to it or its number. */
  setPoolSlotOnline: (id: string, slot: string, link: string) => call<void>("set_pool_slot_online", { id, slot, link }),
  setPoolSlotNote: (id: string, slot: string, note: string) => call<void>("set_pool_slot_note", { id, slot, note }),
  swapPoolSlots: (id: string, a: string, b: string) => call<void>("swap_pool_slots", { id, a, b }),
  clearPoolSlot: (id: string, slot: string) => call<void>("clear_pool_slot", { id, slot }),
  getMatches: () => call<Match[]>("get_matches"),
  createMatch: (pool: string, patch: MatchPatch) => call<string>("create_match", { pool, patch }),
  updateMatch: (id: string, patch: MatchPatch) => call<void>("update_match", { id, patch }),
  deleteMatch: (id: string) => call<void>("delete_match", { id }),
  /** The room it's played in, by a link or number; none with an empty one. */
  setMatchRoom: (id: string, link: string) => call<void>("set_match_room", { id, link }),
  refreshMatch: (id: string) => call<Match>("refresh_match", { id }),
};

const besideOsu = {
  launchOsu: (client: Client) => call<void>("launch_osu", { client }),
  osuRunning: () => call<Record<Client, boolean>>("osu_running"),
  /** Asks it to close, and says how many windows were asked. */
  closeOsu: (client: Client) => call<number>("close_osu", { client }),
  closeLazer: () => call<number>("close_lazer"),
  tosuStatus: () => call<{ running: boolean; path: string | null }>("tosu_status"),
  setTosuPath: (path: string) => call<Settings>("set_tosu_path", { path }),
  startTosu: () => call<void>("start_tosu"),
  /** Puts osu!mate on the list of who may ask tosu (Windows). It may have to start again for that. */
  tosuLetIn: () => call<Record<"changed" | "restarted", boolean>>("tosu_let_in"),
  heartScan: () => call<HeartDevice[]>("heart_scan"),
  heartConnect: (id: string, name: string) => call<void>("heart_connect", { id, name }),
  heartDisconnect: () => call<void>("heart_disconnect"),
  discordSet: (activity: Activity | null) => call<void>("discord_set", { activity }),
  discordStatus: () => call<Record<"configured" | "connected", boolean>>("discord_status"),
  discordPost: (url: string, post: { title: string; text: string; url?: string; image?: string }) => call<void>("discord_post", { url, post }),
  /** Turns the page for a phone on or off, or only says where it is. */
  phonePage: (on: boolean | null = null) => call<Record<"url" | "qr", string> | null>("phone_page", { on }),
  setPhone: (state: unknown) => call<void>("set_phone", { state }),
};

const companion = {
  openCompanion: (right: boolean, bottom: boolean, at: CompanionAt | null) => call<void>("open_companion", { right, bottom, at }),
  closeCompanion: () => call<void>("close_companion"),
  placeCompanion: (right: boolean, bottom: boolean) => call<void>("place_companion", { right, bottom }),
  companionMoved: () => call<CompanionAt | null>("companion_moved"),
  companionOptions: (hide: boolean, through: boolean) => call<void>("companion_options", { hide, through }),
  /** Makes it as large as what's in it. True if it grows upwards. */
  fitCompanion: (width: number, height: number, zoom: number) => call<boolean>("fit_companion", { width, height, zoom }),
  poolChoices: () => call<PoolChoice[]>("pool_choices"),
  poolRows: (id: string, since: number) => call<PoolRow[]>("pool_rows", { id, since }),
  showMain: () => call<void>("show_main"),
};

const system = {
  notify: (title: string, body: string) => call<void>("notify", { title, body }),
  setTray: (on: boolean, open: string, quit: string) => call<void>("set_tray", { on, open, quit }),
  /** [what, how much], for a report. */
  systemInfo: () => call<[string, string][]>("system_info"),
  openInspector: () => call<void>("open_inspector"),
  /** The bytes are all there is room for in such a call, so the words go in its headers. */
  saveFile: (kind: "csv" | "json" | "png", name: string, data: Uint8Array, title: string, filter: string): Chosen<string> => {
    const headers = Object.entries({ kind, name, title, filter }).map(([key, value]) => [`x-osu-mate-${key}`, encodeURIComponent(value)]);
    return call("save_file", data, { headers: Object.fromEntries(headers) });
  },
};

export const api = {
  ...settings, ...library, ...charts, ...replays, ...collections, ...beatmaps, ...skins, ...account, ...others, ...training, ...tournaments, ...besideOsu, ...companion, ...system,
};

// ── what Rust tells by itself ──

export const onScanProgress = hears<ScanProgress>("scan-progress");
export const onCareProgress = hears<Pick<ScanProgress, "done" | "total">>("care-progress");
export const onImportProgress = hears<ImportProgress>("import-progress");
/** how much of osu!'s site was read */
export const onPlayedProgress = hears<number>("played-progress");
export const onLivePlay = hears<LivePlay>("live-play");
/** The plays are others now; with true the library's best ones too. */
export const onHistoryChanged = hears<boolean>("history-changed");
/** A skin on its way, in bytes; the last is 0 if it isn't known. */
export const onSkinProgress = (heard: (slug: string, done: number, total: number) => void): Promise<() => void> =>
  hears<[string, number, number]>("skin-progress")((step) => heard(...step));
/** All charts are looked at after they were read in. */
export const onAnalysis = (step: (progress: ScanProgress) => void, done: () => void): Promise<(() => void)[]> =>
  Promise.all([hears<ScanProgress>("analysis-progress")(step), hears<unknown>("analysis-done")(done)]);
