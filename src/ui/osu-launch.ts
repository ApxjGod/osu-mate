/* osu-launch.ts: osu! itself. The menu has a button that starts it, or closes it while it's open;
 * notices that need osu!lazer closed get one that does that. Closing is asking: osu! may still want
 * to know something first, so it's given some time. */
import { api, asApiError, isLinux, isMac } from "../lib/api";
import { t } from "../lib/i18n";
import { setPrefs, store } from "../lib/store";
import { openMenu, toast } from "./controls";
import { icon } from "./icons";

type Osu = "lazer" | "stable";
const NAME: Record<Osu, string> = { lazer: "osu!lazer", stable: "osu!stable" };
const LOOK_EVERY = 2000;
/** how long osu! may take to start, and to close */
const STARTS = 1500;
const CLOSES = 15_000;

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const trouble = (e: unknown): void => void toast(asApiError(e).message, { kind: "danger", timeout: 5000 });

/** Waits until it's gone. False if it's still there after `CLOSES`. */
async function gone(isOpen: () => Promise<boolean>): Promise<boolean> {
  for (const until = Date.now() + CLOSES; Date.now() < until; ) {
    await wait(1000);
    if (!(await isOpen())) return true;
  }
  return false;
}

function stillOpen(osu: Osu): void {
  toast(osu === "lazer" ? t("osu!lazer is still open. It may be asking something (downloads running?), have a look at it.") : t("osu!stable is still open, have a look at it."), { timeout: 7000 });
}

// ── the menu's button ────────────────────────────────────────────────────────

let button: HTMLElement | null = null;
let isOpen: Record<Osu, boolean> = { lazer: false, stable: false };
/** what the button is at */
let busy: { osu: Osu; at: "starting" | "closing" } | null = null;

const hasStable = (): boolean => !isMac && !isLinux && !!(store.status?.stable?.install || store.status?.stable?.defaultPath);
const chosen = (): Osu => (store.prefs.launchClient === "stable" && hasStable() ? "stable" : "lazer");

export const launchHtml = (): string => `<div class="side-play">
  <button class="side-play-go" type="button">${icon("play", "side-play-ic")}<span class="side-play-label"></span></button>
  <button class="side-play-pick" type="button" aria-label="${t("Pick which osu! to start")}" data-tip="${t("Pick which osu! to start")}">${icon("chevron-down")}</button></div>`;

/** Draws the button in `root`; from the first time on it looks after itself. */
export function renderLaunch(root: HTMLElement): void {
  const found = root.querySelector<HTMLElement>(".side-play");
  if (found && found !== button) wire((button = found));
  draw();
}

function wire(el: HTMLElement): void {
  const pick = el.querySelector<HTMLElement>(".side-play-pick")!;
  el.querySelector(".side-play-go")!.addEventListener("click", () => void press());
  pick.addEventListener("click", () => {
    const options = (["lazer", "stable"] as const).map((osu) => ({
      label: NAME[osu],
      checked: osu === chosen(),
      action: () => {
        setPrefs({ launchClient: osu });
        draw();
      },
    }));
    openMenu(pick, options, { minWidth: 170 });
  });
  const seen = (): void => void (document.hidden || look());
  setInterval(seen, LOOK_EVERY);
  document.addEventListener("visibilitychange", seen);
  window.addEventListener("focus", seen);
  seen();
}

function draw(): void {
  if (!button) return;
  const osu = chosen();
  const name = NAME[osu];
  const closing = busy?.osu === osu && busy.at === "closing";
  const text = closing ? t("Closing…") : isOpen[osu] ? t("Close {name}", { name }) : t("Play {name}", { name });
  const go = button.querySelector<HTMLButtonElement>(".side-play-go")!;
  button.classList.toggle("running", isOpen[osu]);
  button.querySelector<HTMLElement>(".side-play-pick")!.hidden = !hasStable();
  button.querySelector(".side-play-label")!.textContent = text;
  go.querySelector("use")?.setAttribute("href", isOpen[osu] ? "#i-stop" : "#i-play");
  go.disabled = closing;
  go.setAttribute("aria-label", text);
  // with the menu folded up, only the icon is left
  go.toggleAttribute("data-tip", document.body.classList.contains("sidebar-collapsed"));
  if (go.hasAttribute("data-tip")) go.dataset.tip = text;
}

async function look(): Promise<void> {
  // if that can't be found out (or in the browser), the button stays as it is
  const now = await api.osuRunning().catch(() => isOpen);
  const changed = now.lazer !== isOpen.lazer || now.stable !== isOpen.stable;
  isOpen = now;
  if (changed) draw();
}

async function press(): Promise<void> {
  // pressed twice, it's still meant once
  if (busy) return;
  const osu = chosen();
  busy = { osu, at: isOpen[osu] ? "closing" : "starting" };
  draw();
  try {
    if (busy.at === "starting") {
      await api.launchOsu(osu);
      toast(t("Starting {name}…", { name: NAME[osu] }), { timeout: 2500 });
      await wait(STARTS);
    } else if ((await api.closeOsu(osu)) && !(await gone(async () => (await look(), isOpen[osu])))) stillOpen(osu);
  } catch (e) {
    trouble(e);
  }
  busy = null;
  await look();
  draw();
}

// ── closing osu!lazer from a notice ──────────────────────────────────────────

let closingLazer = false;

export const closeLazerHtml = (): string =>
  `<button class="btn btn-sm close-lazer" type="button"${closingLazer ? " disabled" : ""}>${closingLazer ? t("Closing…") : t("Close osu!lazer")}</button>`;

/** Lets those buttons in `root` work. `stillRunning` looks again, and draws the notice anew. */
export function wireCloseLazer(root: HTMLElement, stillRunning: () => Promise<boolean>): void {
  root.addEventListener("click", async ({ target }) => {
    const pressed = (target as Element).closest<HTMLButtonElement>(".close-lazer");
    if (!pressed || closingLazer) return;
    closingLazer = pressed.disabled = true;
    pressed.textContent = t("Closing…");
    try {
      if ((await api.closeLazer()) && !(await gone(stillRunning))) stillOpen("lazer");
    } catch (e) {
      trouble(e);
    }
    closingLazer = false;
    await stillRunning();
  });
}
