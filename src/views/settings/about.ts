/* about.ts: osu!mate itself: its version, updates, terms, and help. */
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, isLinux } from "../../lib/api";
import { needOnline } from "../../lib/consent";
import { esc, relativeTime } from "../../lib/format";
import { t } from "../../lib/i18n";
import { store } from "../../lib/store";
import { canUpdate, checkForUpdate, downloadText, installUpdate, updateEvents, updateState } from "../../lib/updater";
import { player } from "../../player";
import { uiConfirm } from "../../ui/controls";
import { openChangelog } from "../changelog";
import { openReport } from "../report-dialog";
import { startTour } from "../tour";
import { accountEvents, forgetAccount, loggedIn } from "./account";
import { button, missing, type Page, type RowParts, toggle } from "./rows";

const DOCS = "https://github.com/ApxjGod/osu-mate/blob/main/";

function updates(): RowParts {
  const now = updateState();
  const waits = (label: string): HTMLButtonElement[] => [button(label, () => {}, { off: true })];
  const install = (label: string): HTMLButtonElement[] => [button(label, () => installUpdate(), { kind: "primary", picture: "download" })];
  const check = (label: string): HTMLButtonElement[] => [button(label, () => checkForUpdate(true))];
  const usual = t("osu!mate checks its GitHub releases for updates.");
  if (!canUpdate) {
    return { controls: [], about: isLinux ? t("On Linux, osu!mate doesn't update itself yet: download the latest release from GitHub and install it again the way you did (the AppImage, the .deb or the Arch command).") : usual };
  }
  const version = "version" in now ? esc(now.version ?? "") : "";
  switch (now.phase) {
    case "checking":
      return { about: usual, controls: waits(t("Checking…")) };
    case "current":
      return { about: t("You have the latest version (checked {when}).", { when: relativeTime(now.at) }), controls: check(t("Check for updates")) };
    case "available":
      return { about: t("osu!mate {version} is out. Installing it restarts osu!mate.", { version }), controls: install(t("Update to {version}", { version })) };
    case "downloading":
      return { about: t("Downloading osu!mate {version}…", { version }), controls: waits(downloadText(now)) };
    case "installing":
      return { about: t("Installing osu!mate {version}. osu!mate closes for a moment and opens again.", { version }), controls: waits(t("Installing…")) };
    case "error":
      return { about: missing(esc(now.message)), controls: version ? install(t("Try again")) : check(t("Try again")) };
    default:
      return { about: usual, controls: check(t("Check for updates")) };
  }
}

/** Going online shows the terms first; going offline also logs out of osu!. */
async function setOnline(on: boolean, input: HTMLInputElement): Promise<void> {
  if (on) {
    input.checked = false;
    input.checked = await needOnline();
    return;
  }
  const sure = !loggedIn() || (await uiConfirm(t("Turn online features off? osu!mate will log out of osu! on this PC."), { title: t("Online features and downloads"), confirmLabel: t("Turn them off") }));
  input.checked = !sure;
  if (!sure) return;
  input.disabled = true;
  try {
    store.settings = await api.setOnline(false);
    forgetAccount();
  } catch (error) {
    input.checked = true;
    throw error;
  } finally {
    input.disabled = false;
  }
}

export function aboutPage(page: Page): void {
  const opens = (title: string, about: string, run: () => unknown, label = t("Open")): void => void page.row(title, about, button(label, run));
  const self = page.row("osu!mate", t("osu!mate reads osu!lazer's database from a private copy. Beatmaps and collections you put into lazer go in through lazer's own code: while lazer is closed only on versions tested with osu!mate and with a backup of its database first, while it's open beatmaps are handed to lazer, which adds them itself."));
  void getVersion().then((version) => self.set({ title: `osu!mate ${esc(version)}` })).catch(() => {});
  const update = page.row(t("Updates"));
  const draw = (): void => update.set(updates());
  page.until(updateEvents.on("change", draw));
  draw();
  opens(t("Changelog"), t("What each update added or changed."), () => openChangelog());

  page.heading(t("Help"));
  opens(t("A look around"), t("The short tour of the pages in the sidebar."), () => startTour(), t("Start"));
  opens(t("Report a problem"), t("Puts together what osu!mate's makers need, without your name, folders or accounts, for you to read and post."), () => openReport());
  if (isLinux) {
    opens(t("Inspector"), t("WebKit's developer tools. Its Timelines show what makes osu!mate slow on this PC."), () => api.openInspector());
    opens(t("Render test"), t("A plain moving canvas in osu!mate's window with its frames per second, with or without the song that's loaded. Back to osu!mate with the button at the top."), () => {
      if (player.audio.currentSrc) sessionStorage.setItem("osu-mate.renderTestSong", player.audio.currentSrc);
      location.href = "/canvas-test.html";
    });
  }

  page.heading("Internet");
  const online = t("Online features and downloads");
  const input = toggle(online, !!store.settings?.online, setOnline);
  page.row(online, t("Beatmap and skin browsing use public sources. osu!mate's login service handles OAuth only; profile and score requests go directly to osu!. Turning online features off logs out of osu! on this PC."), input);
  // logging in turns them on
  page.until(accountEvents.on("change", () => (input.checked = !!store.settings?.online)));
  opens(t("Terms"), t("What the online features and downloads come with, and what gets them blocked."), () => openUrl(`${DOCS}TERMS.md`));
  opens(t("Privacy"), t("Your library and scores stay on this PC. Profile and score data is requested from osu! when you sign in."), () => openUrl(`${DOCS}PRIVACY.md`));
}
