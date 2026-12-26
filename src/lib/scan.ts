/* scan.ts: reads osu!'s library in. One at a time: who asks while it runs waits for the same one. */
import { api, asApiError, onScanProgress } from "./api";
import { t } from "./i18n";
import { events, refreshStatus, reloadLibrary, store } from "./store";
import type { ApiError, ScanProgress } from "./types";

type Outcome = { ok: true } | { ok: false; error: ApiError };

/** The steps in their order, with about how many percent of the time each takes. */
const STEPS = [
  { stage: "copy", percent: 6, label: t("Copying lazer's database") },
  { stage: "sets", percent: 72, label: t("Reading beatmaps") },
  { stage: "scores", percent: 8, label: t("Reading scores") },
  { stage: "collections", percent: 4, label: t("Reading collections") },
  { stage: "import", percent: 4, label: t("Saving") },
  { stage: "stable", percent: 6, label: t("Reading osu!stable") },
];

export function describeScan(now: ScanProgress | null): { label: string; fraction: number } {
  if (!now) return { label: t("Starting"), fraction: 0 };
  const done = now.total > 0 ? Math.min(now.done / now.total, 1) : 0;
  let before = 0;
  for (const { stage, percent, label } of STEPS) {
    if (stage === now.stage) return { label, fraction: (before + percent * done) / 100 };
    before += percent;
  }
  return { label: t("Working"), fraction: done };
}

let running: Promise<Outcome> | null = null;
export const isScanning = (): boolean => !!running;

const tell = (now: ScanProgress | null): void => {
  store.scan = now;
  events.emit("scan", now);
};

async function read(): Promise<Outcome> {
  const quiet = await onScanProgress(tell);
  tell({ stage: "copy", done: 0, total: 1 });
  try {
    for (const step of [api.scanLibrary, reloadLibrary, refreshStatus]) await step();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: asApiError(error) };
  } finally {
    quiet();
    // told as finished only once it is: who hears it may start the next one
    running = null;
    tell(null);
  }
}

export function runScan(): Promise<Outcome> {
  running ??= read();
  return running;
}
