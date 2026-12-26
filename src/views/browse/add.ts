/* add.ts: a found set's way into osu!, as its card shows it. */
import { api } from "../../lib/api";
import { esc, pct } from "../../lib/format";
import { fromRust, t, tn } from "../../lib/i18n";
import { importSets, importTarget, setImportState, wasCancelled, type SetImport } from "../../lib/importing";
import { store } from "../../lib/store";
import type { FoundSet, LazerImportStatus } from "../../lib/types";
import { toast, uiConfirm } from "../../ui/controls";
import { icon } from "../../ui/icons";
import { closeLazerHtml } from "../../ui/osu-launch";
import { openImport } from "../import";
import { isOwned, type Owned } from "./find";

/** so many at once only after asking */
const MANY = 10;

let lazer: LazerImportStatus | null = null;
export const lazerIsOpen = (): boolean => lazer?.reason === "running";
export async function askLazer(): Promise<void> {
  lazer = await api.lazerImportStatus().catch(() => null);
}

/** Something can be added now. */
export const takes = (): boolean => importTarget() === "stable" || !!lazer?.ready || !!lazer?.handoff;
function whyNot(): string {
  if (!lazer) return t("osu!mate couldn't check osu!lazer");
  return lazerIsOpen() ? t("Close osu!lazer to add sets") : lazer.message ?? t("osu!lazer can't take sets right now");
}
/** Why nothing can be added, and what helps; empty if all is well. */
export function lazerNote(): string {
  if (takes() || !lazer) return "";
  const text = lazerIsOpen() ? t("osu!lazer is open. Close it, and these can be added.") : whyNot();
  return `${icon("info")}<span>${esc(text)}</span>${lazerIsOpen() ? `${closeLazerHtml()}<button class="btn btn-ghost btn-sm" type="button" data-do="recheck">${t("Check again")}</button>` : ""}`;
}

/** It's not there, and not on its way. */
export function canCome(has: Owned, set: number): boolean {
  if (isOwned(has, set)) return false;
  const state = setImportState(set);
  return !state || state.stage === "error" || wasCancelled(state);
}

function wayHtml({ stage, done, total, message }: SetImport): string {
  const share = total ? done / total : 0;
  const loading = stage === "downloading" && total > 0;
  const words: Record<SetImport["stage"], string> = {
    queued: t("Queued"), waiting: t("Waiting"), resolving: t("Waiting"), downloading: loading ? pct(share, 0) : t("Downloading"), held: t("Mirrors busy"),
    ready: t("Downloaded"), importing: t("Importing"), done: t("Imported"), skipped: message ? fromRust(message) : t("Skipped"), error: t("Failed"),
  };
  const over = stage === "done" || stage === "skipped";
  return `<button class="br-state${over ? " over" : ""}" type="button" data-do="way" data-tip="${t("Open Add beatmaps")}" style="--share:${share}">
    ${over ? icon("check") : ""}<span>${esc(words[stage])}</span>${loading ? "<i></i>" : ""}</button>`;
}

/** What a set's card offers: opening it, adding it, or how far it is. */
export function offerHtml(has: Owned, set: number): string {
  if (isOwned(has, set)) return `<button class="btn btn-sm br-open" type="button" data-do="own" data-tip="${t("In library")}" aria-label="${t("In library")}">${icon("library")}</button>`;
  const state = setImportState(set);
  if (state && !canCome(has, set)) return wayHtml(state);
  const failed = state?.stage === "error";
  const about = failed ? t("Failed: {error}. Again?", { error: state.message ? fromRust(state.message) : t("unknown") })
    : !takes() ? whyNot()
    : importTarget() === "stable" ? t("Download it into osu!stable's Songs folder") : t("Download it and put it into osu!lazer");
  return `<button class="btn btn-sm${failed ? " failed" : ""}" type="button" data-do="add"${takes() ? "" : " disabled"} data-tip="${esc(about)}">${icon(failed ? "refresh" : "download")}<span>${failed ? t("Again") : t("Add")}</span></button>`;
}

export function addAllHtml(count: number): string {
  if (!count) return "";
  const off = takes() ? "" : ` disabled data-tip="${esc(whyNot())}"`;
  return `<button class="btn btn-sm" type="button" data-do="add-all"${off}>${icon("download")}<span>${tn(count, "Add the new one", "Add all {n} new ones")}</span></button>`;
}

/** Sends sets on their way. Several open the window that shows how it goes; one can be followed on its card. */
export async function add(sets: FoundSet[]): Promise<void> {
  if (!takes()) return void toast(whyNot(), { kind: "danger", timeout: 3500 });
  if (sets.length >= MANY) {
    const sure = await uiConfirm(t("They're downloaded from the mirrors a few at a time. That can take a while, and you can stop it whenever you like."), {
      title: tn(sets.length, "Add {n} set?", "Add {n} sets?"), confirmLabel: t("Add them"),
    });
    if (!sure) return;
  }
  const { unicode } = store.prefs;
  const how = importSets(sets.map(({ id, title, titleUnicode, artist, artistUnicode }) => ({
    id, title: `${(unicode && artistUnicode) || artist} - ${(unicode && titleUnicode) || title}`,
  })));
  if (how === "none") return;
  if (sets.length > 1) openImport();
  else if (how === "queued") toast(t("Added after the import that's running"), { timeout: 2600 });
}
