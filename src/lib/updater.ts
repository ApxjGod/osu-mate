/* updater.ts: newer versions of osu!mate, from its releases on GitHub. It looks by itself; the player says when to install. */
import { check, type Update } from "@tauri-apps/plugin-updater";
import { asApiError, isLinux, isMac } from "./api";
import { bytes } from "./format";
import { t } from "./i18n";
import { Emitter, events } from "./store";

const MINUTE = 60_000;
const LOOKS = { first: 8000, again: 6 * 60 * MINUTE, patience: 20_000 };

export type UpdateState =
  | { phase: "idle" | "checking" }
  | { phase: "current"; at: number }
  | { phase: "available"; version: string; notes?: string }
  | { phase: "downloading"; version: string; done: number; total?: number }
  | { phase: "installing"; version: string }
  /** with a version it was the installing that failed */
  | { phase: "error"; message: string; version?: string };

/** Only on Windows are the releases signed for it. */
export const canUpdate = !(isMac || isLinux);
export const updateEvents = new Emitter<{ change: UpdateState }>();

let now: UpdateState = { phase: "idle" };
let found: Update | null = null;
export const updateState = (): UpdateState => now;
const become = (next: UpdateState): void => updateEvents.emit("change", (now = next));
const busy = (): boolean => ["checking", "downloading", "installing"].includes(now.phase);

/** installing closes osu!mate, which mustn't happen while it writes into osu!'s library */
let importing = false;
events.on("importing", (on) => (importing = on));

function reason(error: unknown): string {
  console.warn("[update]", error);
  const message = typeof error === "string" ? error : asApiError(error).message;
  if (/signature/i.test(message)) return t("The update isn't signed the way it should be, so osu!mate didn't install it.");
  if (/connect|network|request|dns|timed? ?out/i.test(message)) return t("Couldn't reach the osu!mate update feed. Check your connection.");
  return message || t("The update didn't work.");
}

/** Looks for a newer version. When nobody `asked`, not getting through is nobody's concern. */
export async function checkForUpdate(asked = false): Promise<void> {
  if (!canUpdate || busy()) return;
  const before = now;
  become({ phase: "checking" });
  try {
    found = await check({ timeout: LOOKS.patience });
    become(found ? { phase: "available", version: found.version, notes: found.body } : { phase: "current", at: Date.now() });
  } catch (error) {
    const message = reason(error);
    become(asked ? { phase: "error", message } : before);
  }
}

/** Gets the version found and starts its installer, which ends osu!mate and opens the new one. */
export async function installUpdate(): Promise<void> {
  if (!found || busy()) return;
  const { version } = found;
  if (importing) return become({ phase: "error", version, message: t("lazer is still getting beatmaps. Update after that.") });
  let [done, total]: [number, number | undefined] = [0, undefined];
  const progress = (): void => become({ phase: "downloading", version, done, total });
  progress();
  try {
    await found.downloadAndInstall((step) => {
      if (step.event === "Finished") return become({ phase: "installing", version });
      if (step.event === "Started") total = step.data.contentLength;
      else done += step.data.chunkLength;
      progress();
    });
    become({ phase: "installing", version });
  } catch (error) {
    become({ phase: "error", version, message: reason(error) });
  }
}

/** How far a download is: in percent, or how much it is by now if nobody said how much there is. */
export const downloadText = ({ done, total }: { done: number; total?: number }): string => (total ? `${Math.floor(Math.min(done / total, 1) * 100)}%` : bytes(done));

export function initUpdater(): void {
  if (!canUpdate || import.meta.env.DEV) return;
  const look = (): void => {
    if (now.phase === "idle" || now.phase === "current") void checkForUpdate();
  };
  setTimeout(look, LOOKS.first);
  setInterval(look, LOOKS.again);
}
