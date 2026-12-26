/* library.ts: keeps the library like osu!'s while osu!mate is open. */
import { listen } from "@tauri-apps/api/event";
import { isTauri, onAnalysis } from "../lib/api";
import { t } from "../lib/i18n";
import { isImporting } from "../lib/importing";
import { isScanning, runScan } from "../lib/scan";
import { clearSkins, loadSkinList } from "../lib/skin/skins";
import { events, refreshStatus, reloadLibrary, setPrefs, store } from "../lib/store";
import { toast } from "../ui/controls";
import { showReading } from "./navigation";

/** ms nothing may change in lazer before osu!mate reads it again */
const QUIET = 4000;

/** Reads osu! again if something changed there. */
export async function catchUp(): Promise<void> {
  const status = await refreshStatus().catch(() => null);
  // an import does that itself when it's done
  if (!status?.changed || status.scanning || isImporting() || store.settings?.autoRescan === false) return;
  const result = await runScan();
  if (!result.ok) toast(t("Couldn't update the library: {error}", { error: result.error.message }), { kind: "danger", timeout: 6000 });
}

let wait = 0;
/** Beatmaps came to lazer, by osu!mate or not. */
function changed(): void {
  clearTimeout(wait);
  wait = window.setTimeout(async () => {
    const status = await refreshStatus().catch(() => null);
    if (isImporting() || isScanning() || status?.scanning) changed();
    else void catchUp();
  }, QUIET);
}

/** For somebody new, the mode they play most is chosen: if it's clear which one that is. */
export function chooseMode(): void {
  if (store.prefs.defaultsApplied || !store.snap) return;
  const plays = [0, 0, 0, 0];
  for (const { best, mode } of store.snap.maps) if (best && mode in plays) plays[mode] += best.plays;
  const all = plays.reduce((sum, some) => sum + some);
  const most = Math.max(...plays);
  setPrefs({ defaultsApplied: true, ...(all >= 20 && most / all >= 0.6 ? { mode: plays.indexOf(most) } : {}) });
}

export function startLibrary(): void {
  // new skins may have come too
  events.on("library", () => {
    clearSkins();
    void loadSkinList().catch(() => {});
  });
  if (!isTauri) return;
  void listen("lazer-maps", changed);
  void onAnalysis(showReading, () => {
    showReading(null);
    if (store.snap) void reloadLibrary().catch((error) => console.warn("[analysis]", error));
  });
}
