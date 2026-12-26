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
  page.row(title, t("Re-import when osu!lazer's or osu!stable's library changed since the last import."),
    toggle(title, store.settings?.autoRescan !== false, (on) => change({ autoRescan: on })));

  // ── lazer's files ──
  const chooseFolder = async (): Promise<void> => {
    const chosen = await pick(t("osu!lazer data folder"), store.status?.install?.path ?? store.status?.defaultPath);
    if (!chosen) return;
    if (!(await api.inspectLazerPath(chosen))) return wrong(t("That folder doesn't contain an osu!lazer database."));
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
        : `${nowhere(chosen)}<br>${t("Needed to add beatmaps. Pick the folder it's installed in (on Linux the one with its AppImage).")}`,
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
    if (!(await api.inspectStablePath(chosen))) return wrong(t("That folder doesn't hold osu!stable (an osu!.db and a Songs folder)."));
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
      if (!on) return t("Off: only osu!lazer's beatmaps are in the library.");
      if (store.settings?.stablePath || !now?.defaultPath) return nowhere(!!store.settings?.stablePath);
      return missing(t("Not found in {path}", { path: esc(now.defaultPath) }));
    }
    const { counts, scannedAt } = now;
    const lines = [path(esc(now.install.path))];
    if (counts && scannedAt) lines.push(`${counted(counts)}${counts.scores ? `, ${tn(counts.scores, "{n} play", "{n} plays")}` : ""}. ${t("Ones lazer has too show once.")}`);
    else if (on) lines.push(t("Its beatmaps come in with the next import."));
    if (store.settings?.stableImport) lines.push(missing(t("Add beatmaps can put sets into its Songs folder.")));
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
    return `${counted(counts)}, ${tn(counts.scores, "{n} score", "{n} scores")}. ${changed ? t("Imported {when}. osu! has changed since then.", { when }) : t("Imported {when}.", { when })}`;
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
    toast(on ? t("Imports can go into osu!stable now. Pick it at the top of Add beatmaps.") : t("Imports go only into osu!lazer again."), { kind: on ? "success" : "info" });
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
    t("osu!mate never writes into osu!stable's files, with this one exception: Add beatmaps and Browse can then put downloaded sets into stable's Songs folder, and stable imports them with its own code the next time it starts. osu!mate can't check or undo that import, and it doesn't make backups of stable."),
    { title: t("Import into osu!stable?"), confirmLabel: t("I understand"), danger: true },
  );
  if (!sure) return false;
  const word = t("stable");
  const typed = await uiPrompt(t("Nothing in the Songs folder is ever replaced or removed; a set that's already there is left alone. Type “{word}” to turn it on.", { word }), {
    title: t("Turn on importing into osu!stable"), placeholder: word, confirmLabel: t("Turn on"), maxLength: 20,
  });
  const right = typed?.toLowerCase() === word.toLowerCase();
  if (typed !== null && !right) toast(t("Not turned on: that wasn't “{word}”.", { word }));
  return right;
}
