/* library.ts: where osu! is, and how its beatmaps get here. */
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../../lib/api";
import { esc, relativeTime } from "../../lib/format";
import { t, tn } from "../../lib/i18n";
import { describeScan, isScanning, runScan } from "../../lib/scan";
import { events, refreshStatus, store } from "../../lib/store";
import type { Settings } from "../../lib/types";
import { openMenu, toast, uiConfirm, uiPrompt } from "../../ui/controls";
import { button, failed, missing, type Page, path, toggle } from "./rows";

const change = async (patch: Partial<Settings>): Promise<void> => {
  store.settings = await api.updateSettings(patch);
};
const counted = ({ sets, maps }: { sets: number; maps: number }): string => `${tn(sets, "{n} set", "{n} sets")}, ${tn(maps, "{n} difficulty", "{n} difficulties")}`;
const nowhere = (chosen: boolean): string => missing(chosen ? t("Not found in the chosen folder") : t("Not found"));
const pick = async (title: string, from: string | null | undefined): Promise<string | null> => {
  const folder = await open({ directory: true, title, defaultPath: from ?? undefined });
  return typeof folder === "string" ? folder : null;
};
const wrong = (message: string): void => void toast(message, { kind: "danger" });

async function read(done: string): Promise<void> {
  const result = await runScan();
  if (!result.ok) toast(result.error.message, { kind: "danger", timeout: 6000 });
  else if (done) toast(done, { kind: "success" });
}

export function libraryPage(page: Page): void {
  const folder = page.row(t("osu!lazer data folder"));
  const program = page.row(t("osu!lazer program"));
  const stable = page.row("osu!stable");
  const library = page.row(t("Library"));
  const title = t("Keep up to date");
  page.row(title, t("Reads osu!lazer and osu!stable again by itself when something is new there."),
    toggle(title, store.settings?.autoRescan !== false, (on) => change({ autoRescan: on })));

  // ── lazer's files ──
  const chooseFolder = async (): Promise<void> => {
    const chosen = await pick(t("osu!lazer data folder"), store.status?.install?.path ?? store.status?.defaultPath);
    if (!chosen) return;
    if (!(await api.inspectLazerPath(chosen))) return wrong(t("osu!lazer isn't in that folder."));
    await change({ lazerPath: chosen });
    await refreshStatus();
  };
  const usualFolder = async (): Promise<void> => {
    await change({ lazerPath: null });
    await refreshStatus();
  };
  const drawFolder = (): void => {
    const [install, chosen] = [store.status?.install, !!store.settings?.lazerPath];
    folder.set({
      about: install ? path(esc(install.storage)) : nowhere(chosen),
      controls: [...(chosen ? [button(t("Use default"), usualFolder, { kind: "ghost" })] : []), button(t("Change"), chooseFolder, { picture: "folder" })],
    });
  };

  // ── lazer itself: beatmaps are put into its library with its own code ──
  const chooseProgram = async (): Promise<void> => {
    const chosen = await pick(t("osu!lazer program folder"), store.settings?.lazerAppPath);
    if (!chosen) return;
    if (!(await api.inspectLazerApp(chosen))) return wrong(t("osu!lazer isn't in that folder."));
    await change({ lazerAppPath: chosen });
    await drawProgram();
  };
  const usualProgram = async (): Promise<void> => {
    await change({ lazerAppPath: null });
    await drawProgram();
  };
  const drawProgram = async (): Promise<void> => {
    const status = await api.lazerImportStatus().catch(() => null);
    const chosen = !!store.settings?.lazerAppPath;
    program.set({
      about: status?.app
        ? `${path(esc(status.app))}<br>osu!lazer ${esc((status.version ?? "").replace("-lazer", ""))}`
        : `${nowhere(chosen)}<br>${t("osu!mate needs the game itself to add beatmaps. Pick its folder, on Linux the one with the AppImage.")}`,
      controls: [...(chosen ? [button(t("Use default"), usualProgram, { kind: "ghost" })] : []), button(t("Change"), chooseProgram, { picture: "folder" })],
    });
  };

  // ── stable ──
  const again = async (): Promise<void> => {
    await refreshStatus();
    if (store.status?.scannedAt && !isScanning()) await read("");
  };
  const chooseStable = async (): Promise<void> => {
    const now = store.status?.stable;
    const chosen = await pick(t("osu!stable folder"), now?.install?.path ?? now?.defaultPath);
    if (!chosen) return;
    if (!(await api.inspectStablePath(chosen))) return wrong(t("osu!stable isn't in that folder: there should be an osu!.db and a Songs folder."));
    await change({ stablePath: chosen, useStable: true });
    await again();
  };
  const usualStable = async (): Promise<void> => {
    await change({ stablePath: null });
    await again();
  };
  const useStable = async (on: boolean): Promise<void> => {
    await change({ useStable: on });
    await again();
  };
  const aboutStable = (): string => {
    const [now, on] = [store.status?.stable, store.settings?.useStable !== false];
    if (!now?.install) {
      if (!on) return t("It's off, so the library only has what's in osu!lazer.");
      if (store.settings?.stablePath || !now?.defaultPath) return nowhere(!!store.settings?.stablePath);
      return missing(t("Not found in {path}", { path: esc(now.defaultPath) }));
    }
    const { counts, scannedAt } = now;
    const lines = [path(esc(now.install.path))];
    if (counts && scannedAt) lines.push(`${counted(counts)}${counts.scores ? `, ${tn(counts.scores, "{n} play", "{n} plays")}` : ""}. ${t("Ones lazer has too show once.")}`);
    else if (on) lines.push(t("After the next import its beatmaps are here, too."));
    if (store.settings?.stableImport) lines.push(missing(t("Allows Add beatmaps to use its Songs folder.")));
    return lines.join("<br>");
  };
  const drawStable = (): void =>
    stable.set({
      about: aboutStable(),
      controls: [
        ...(store.status?.stable?.install ? [button(t("More"), (at) => writeMenu(at, drawStable), { picture: "more-vert", bare: true })] : []),
        ...(store.settings?.stablePath ? [button(t("Use default"), usualStable, { kind: "ghost" })] : []),
        button(t("Change"), chooseStable, { picture: "folder" }),
        toggle(t("Use osu!stable's beatmaps"), store.settings?.useStable !== false, useStable),
      ],
    });

  // ── what's in the library ──
  const aboutLibrary = (): string => {
    if (isScanning()) {
      const { label, fraction } = describeScan(store.scan);
      return `${label}… ${Math.round(fraction * 100)}%`;
    }
    const { scannedAt, counts, changed } = store.status ?? {};
    if (!scannedAt || !counts) return t("Not imported yet.");
    const when = relativeTime(scannedAt);
    return `${counted(counts)}, ${tn(counts.scores, "{n} score", "{n} scores")}. ${changed ? t("There's something new in osu! since the import {when}.", { when }) : t("Imported {when}.", { when })}`;
  };
  const draw = (): void => {
    drawFolder();
    drawStable();
    const can = !isScanning() && !!(store.status?.install || store.status?.stable?.install);
    library.set({ about: `<span class="num">${aboutLibrary()}</span>`, controls: [button(t("Import now"), () => read(t("Library imported")), { picture: "refresh", off: !can })] });
  };
  page.until(events.on("status", draw));
  page.until(events.on("scan", draw));
  draw();
  void drawProgram();
}

// ── into stable's folder: the one place where osu!mate writes something of stable's, so it isn't easy to turn on ──

function writeMenu(at: HTMLElement, drawn: () => void): void {
  const set = async (on: boolean): Promise<void> => {
    await change({ stableImport: on });
    drawn();
    toast(on ? t("Add beatmaps can use osu!stable now, you choose at the top there.") : t("Imports go only into osu!lazer again."), { kind: on ? "success" : "info" });
  };
  const turnOn = async (): Promise<void> => {
    if (await reallyWrite()) await set(true);
  };
  openMenu(at, [store.settings?.stableImport
    ? { label: t("Stop importing into osu!stable"), action: () => void set(false).catch(failed) }
    : { label: t("Import into osu!stable…"), action: () => void turnOn().catch(failed) }]);
}

async function reallyWrite(): Promise<boolean> {
  const sure = await uiConfirm(
    t("This is the only thing that osu!mate ever writes into osu!stable: sets from Add beatmaps and Browse go into its Songs folder, and stable adds them itself when it starts. There's no backup of stable, and osu!mate can neither check what stable does with them nor take it back."),
    { title: t("Import into osu!stable?"), confirmLabel: t("I understand"), danger: true },
  );
  if (!sure) return false;
  const word = t("stable");
  const typed = await uiPrompt(t("What's in the Songs folder already stays as it is. To turn this on, type “{word}”.", { word }), {
    title: t("Turn on importing into osu!stable"), placeholder: word, confirmLabel: t("Turn on"), maxLength: 20,
  });
  const right = typed?.toLowerCase() === word.toLowerCase();
  if (typed !== null && !right) toast(t("Not turned on: that wasn't “{word}”.", { word }));
  return right;
}
