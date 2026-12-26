/* server.ts: the pages for OBS are on or off. They're served on this PC only (src-tauri/src/overlay.rs). */
import { invoke } from "@tauri-apps/api/core";
import { asApiError } from "../../lib/api";
import { t } from "../../lib/i18n";
import { Emitter, events, store } from "../../lib/store";
import { toast } from "../../ui/controls";

/** they went on or off, or another match is on stream */
export const overlayEvents = new Emitter<{ change: void }>();

let port: number | null = null;
/** Where they are, while they're on. */
export const overlayPort = (): number | null => port;

function at(now: number | null): void {
  port = now;
  overlayEvents.emit("change", undefined);
}

export async function startOverlay(): Promise<void> {
  try {
    at(await invoke<number>("overlay_start"));
    await syncKeys();
  } catch (error) {
    toast(`${t("Couldn't start the overlay.")} ${asApiError(error).message}`, { kind: "danger" });
    at(port);
  }
}
export async function stopOverlay(): Promise<void> {
  await invoke("overlay_stop").catch(() => {});
  at(null);
}

/** The keyboard is only read (src-tauri/src/keys.rs) while there's a page to show it and that's wanted. */
export async function syncKeys(): Promise<void> {
  const on = port !== null && store.prefs.obs?.keys === true;
  if (port === null && !on) return;
  await invoke<boolean>("obs_keys", { on }).catch((error) => console.warn("[keys]", asApiError(error).message));
}

export function initOverlay(): void {
  // after the window was loaded again they may still be on
  void invoke<number | null>("overlay_port").then((now) => now && at(now));
  // osu!lazer's keys can be others now
  events.on("library", () => void syncKeys());
}
