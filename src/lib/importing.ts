/* importing.ts: sets on their way into a game. One batch goes at a time (src-tauri/src/add_sets.rs
 * does the work); what's added meanwhile waits for the next. The window that shows it is
 * views/import.ts, and pages like Browse follow their own sets through `importEvents`. */
import { toast, uiConfirm } from "../ui/controls";
import { api, asApiError, onImportProgress } from "./api";
import { startCollecting } from "./collecting";
import { needOnline } from "./consent";
import { num } from "./format";
import { t, tn } from "./i18n";
import { tell } from "./reach";
import { Emitter, events, refreshStatus, reloadLibrary, store } from "./store";
import type { CollectorCollection, ImportStage, ImportSummary } from "./types";

export type Place = "lazer" | "stable";
export type From = "links" | "played" | "browse" | "collector";

export interface Incoming {
  link: string;
  set?: number;
  title?: string;
  stage: ImportStage | "waiting";
  /** bytes; for "held" `total` is in seconds */
  done: number;
  total: number;
  message?: string;
}
type Wanted = Pick<Incoming, "link" | "set" | "title">;

/** An osu!Collector collection; `into`: osu!mate's own it goes to, else it gets a new one. */
export type Into = CollectorCollection & { into?: string };

export interface Batch {
  sets: Incoming[];
  to: Place;
  from: From;
  state: "running" | "stopping" | "over";
  began: number;
  summary?: ImportSummary;
  /** why it couldn't begin */
  error?: string;
}

export const importEvents = new Emitter<{
  /** something about this set is new */
  set: number;
  /** the next ones go somewhere else */
  target: Place;
  /** a batch began or ended, or another one waits */
  batch: Batch | null;
  /** one of the batch's sets, by its place in it */
  moved: number;
}>();

let batch: Batch | null = null;
let waiting: { set: Wanted; from: From }[] = [];
/** how each set ended that isn't in the batch any more */
const before = new Map<number, Incoming>();

export const currentBatch = (): Batch | null => batch;
export const isImporting = (): boolean => batch !== null && batch.state !== "over";
export const waitingSets = (): number => waiting.length;
export const isOver = ({ stage }: { stage: string }): boolean => stage === "done" || stage === "skipped" || stage === "error";
/** left out because it was stopped */
export const wasCancelled = ({ stage, message }: { stage: string; message?: string }): boolean => stage === "skipped" && message === "Cancelled";

export function forgetBatch(): void {
  if (isImporting()) return;
  batch = null;
  importEvents.emit("batch", null);
}

/** "2 of 5" for the menu */
export function importProgressText(): string | null {
  if (!batch || !isImporting()) return null;
  return t("{done} of {total}", { done: num(batch.sets.filter(isOver).length), total: num(batch.sets.length + waiting.length) });
}

export interface SetImport {
  stage: Incoming["stage"] | "queued";
  done: number;
  total: number;
  message?: string;
}

export function setImportState(id: number): SetImport | null {
  if (waiting.some(({ set }) => set.set === id)) return { stage: "queued", done: 0, total: 0 };
  return batch?.sets.find((set) => set.set === id) ?? before.get(id) ?? null;
}

// ── where to ─────────────────────────────────────────────────────────────────

let place: Place = "lazer";
/** osu!stable's warning was read; it comes back with the next start */
let warned = false;

export const stableAllowed = (): boolean => !!store.settings?.stableImport && !!store.status?.stable?.install;
export const importTarget = (): Place => (stableAllowed() ? place : "lazer");

/** Where the next sets go. False if the player didn't want to after reading the warning. */
export async function chooseImportTarget(to: Place): Promise<boolean> {
  if (to === "stable" && place !== to && !warned) {
    warned = await uiConfirm(
      t("The sets go into osu!stable's Songs folder, and stable imports them with its own code the next time it starts. This is the one place osu!mate writes into stable's files; it can't check or undo stable's import."),
      { title: t("Import into osu!stable?"), confirmLabel: t("Into osu!stable"), danger: true },
    );
    if (!warned) return false;
  }
  if (place !== to) importEvents.emit("target", (place = to));
  return true;
}

// ── adding ───────────────────────────────────────────────────────────────────

export const setLink = (id: number): string => `https://osu.ppy.sh/beatmapsets/${id}`;

/** Adds sets, now or after those on their way. Ones that are already on theirs are left out. */
export function importSets(sets: { id: number; title: string }[]): "started" | "queued" | "none" {
  const coming = (id: number): boolean => {
    const state = setImportState(id);
    return state !== null && (state.stage === "queued" || (isImporting() && !isOver(state)));
  };
  const wanted = sets.filter(({ id }) => !coming(id)).map(({ id, title }): Wanted => ({ link: setLink(id), set: id, title }));
  if (!wanted.length) return "none";
  if (!isImporting()) {
    void importBatch(wanted, "browse");
    return "started";
  }
  waiting.push(...wanted.map((set) => ({ set, from: "browse" as const })));
  for (const { set } of wanted) importEvents.emit("set", set!);
  importEvents.emit("batch", batch);
  events.emit("importing", true);
  return "queued";
}

export async function stopImport(): Promise<void> {
  if (batch?.state !== "running") return;
  batch.state = "stopping";
  forgetWaiting();
  importEvents.emit("batch", batch);
  await api.cancelImport().catch((e) => console.warn("[import] couldn't be stopped", e));
}

function forgetWaiting(): void {
  const gone = waiting;
  waiting = [];
  for (const { set } of gone) importEvents.emit("set", set.set!);
}

/** Adds all of these. It's done when they and those that came to wait for them are. */
export async function importBatch(wanted: Wanted[], from: From, collections: Into[] = []): Promise<void> {
  if (isImporting() || !(await needOnline())) return;
  for (const set of batch?.sets ?? []) if (set.set && isOver(set)) before.set(set.set, set);
  const now: Batch = (batch = { sets: wanted.map((set) => ({ ...set, stage: "waiting", done: 0, total: 0 })), to: importTarget(), from, state: "running", began: Date.now() });
  events.emit("importing", true);
  importEvents.emit("batch", now);
  for (const { set } of wanted) if (set) importEvents.emit("set", set);

  let told = 0;
  const off = await onImportProgress(({ index, stage, set, title, done, total, message }) => {
    const row = now.sets[index];
    if (!row) return;
    Object.assign(row, { stage, done, total, set: set ?? row.set, title: title ?? row.title, message: message ?? undefined });
    if (row.set) importEvents.emit("set", row.set);
    importEvents.emit("moved", index);
    // the menu's count needn't know of every few bytes
    if (stage === "downloading" || performance.now() - told < 250) return;
    told = performance.now();
    events.emit("importing", true);
  });
  try {
    // first, so that they fill while the maps come in
    for (const collection of collections) await startCollecting(collection);
    now.summary = await api.importBeatmaps(wanted.map(({ link }) => link), now.to);
    await finish(now, now.summary);
  } catch (e) {
    now.error = asApiError(e).message;
    // nothing began: the links can be tried again as they are
    if (now.sets.every((set) => set.stage === "waiting")) now.sets = [];
    toast(t("Import stopped: {error}", { error: now.error }), { kind: "danger", timeout: 6000 });
  }
  off();
  const next = now.state === "running" && !now.error && !now.summary?.stopped ? waiting.splice(0) : [];
  if (!next.length) forgetWaiting();
  now.state = "over";
  events.emit("importing", false);
  importEvents.emit("batch", now);
  for (const { set } of now.sets) if (set) importEvents.emit("set", set);
  if (next.length) await importBatch(next.map(({ set }) => set), next[0].from);
}

async function finish({ to }: Batch, { imported, failed, stopped }: ImportSummary): Promise<void> {
  if (stopped) toast(t("Import stopped: {error}", { error: stopped }), { kind: "danger", timeout: 6000 });
  else if (imported || failed) {
    const good = to === "stable"
      ? tn(imported, "{n} set put into osu!stable's Songs folder", "{n} sets put into osu!stable's Songs folder")
      : tn(imported, "{n} set imported into osu!lazer", "{n} sets imported into osu!lazer");
    const text = [imported && good, failed && t("{n} failed", { n: num(failed) })].filter(Boolean).join(", ");
    toast(text, { kind: imported ? "success" : "danger", timeout: 4200 });
    tell(text);
  }
  // stable has to start first before it has them
  if (!imported || to === "stable") return;
  await reloadLibrary().catch((e) => console.warn("[import] reading the library again failed", e));
  await refreshStatus().catch(() => {});
}

// ── how fast ─────────────────────────────────────────────────────────────────

/** Bytes a second over the last few seconds, and how long the rest should take. */
export class Speed {
  private readonly loaded = new Map<number, number>();
  private readonly steps: [when: number, bytes: number][] = [];

  /** `bytes` of set `index` are there. */
  add(index: number, bytes: number, now = performance.now()): void {
    const more = bytes - (this.loaded.get(index) ?? 0);
    this.loaded.set(index, bytes);
    // less than before: it's from another mirror now
    if (more > 0) this.steps.push([now, more]);
  }

  now(now = performance.now(), over = 6000): number {
    while (this.steps.length && this.steps[0][0] < now - over) this.steps.shift();
    if (this.steps.length < 2) return 0;
    const span = Math.max(1000, now - this.steps[0][0]);
    return this.steps.reduce((sum, [, bytes]) => sum + bytes, 0) / (span / 1000);
  }
}

/** Seconds that are left, going by how long it took so far; none while that would be a guess. */
export function timeLeft(done: number, all: number, seconds: number): number | null {
  return done >= 5 && seconds >= 10 && done < all ? (seconds / done) * (all - done) : null;
}
